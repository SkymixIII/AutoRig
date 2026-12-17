import * as THREE from 'three';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

/**
 * Animations Mixamo (ou toute animation sur un squelette aux noms Mixamo)
 * appliquées au rig généré.
 *
 * Les poses de repos diffèrent (T-pose Mixamo, A-pose du perso, orientation
 * des os…) : on transfère des rotations MONDE. Pour chaque os :
 *   rotation_cible(t) = [source(t) · source_repos⁻¹] · alignement · cible_repos
 * où « alignement » fait pointer l'os cible dans la même direction que l'os
 * source au repos (bras en T vs bras en A…). La translation des hanches est
 * mise à l'échelle de la hauteur des hanches.
 */

export const canonicalName = ( name ) => name.replace( /^.*mixamorig\d*[:_]?/i, '' ).replace( /^.*:/, '' );

/** Enfant « direction » de chaque os (même logique que les segments du skinning). */
const DIR_CHILD = {
	Hips: 'Spine', Spine: 'Spine1', Spine1: 'Spine2', Spine2: 'Neck', Neck: 'Head', Head: 'HeadTop_End',
};
for ( const S of [ 'Left', 'Right' ] ) {

	Object.assign( DIR_CHILD, {
		[ `${ S }Shoulder` ]: `${ S }Arm`, [ `${ S }Arm` ]: `${ S }ForeArm`, [ `${ S }ForeArm` ]: `${ S }Hand`, [ `${ S }Hand` ]: `${ S }HandMiddle1`,
		[ `${ S }UpLeg` ]: `${ S }Leg`, [ `${ S }Leg` ]: `${ S }Foot`, [ `${ S }Foot` ]: `${ S }ToeBase`, [ `${ S }ToeBase` ]: `${ S }Toe_End`,
	} );
	for ( const f of [ 'Thumb', 'Index', 'Middle', 'Ring', 'Pinky' ] ) for ( let i = 1; i < 4; i ++ ) DIR_CHILD[ `${ S }Hand${ f }${ i }` ] = `${ S }Hand${ f }${ i + 1 }`;

}

/** Charge un fichier d'animation (FBX Mixamo, GLB/glTF). */
export async function loadAnimationFile( name, buffer ) {

	const ext = name.split( '.' ).pop().toLowerCase();
	let object;
	let clips;
	if ( ext === 'fbx' ) {

		object = new FBXLoader().parse( buffer, '' );
		clips = object.animations || [];

	} else if ( ext === 'glb' || ext === 'gltf' ) {

		const data = ext === 'glb' ? buffer : new TextDecoder().decode( buffer );
		const gltf = await new Promise( ( res, rej ) => new GLTFLoader().parse( data, '', res, rej ) );
		object = gltf.scene;
		clips = gltf.animations || [];

	} else {

		throw new Error( `Format d'animation non pris en charge : .${ ext } (FBX Mixamo, GLB ou glTF)` );

	}

	clips = clips.filter( ( c ) => c.tracks.length && c.duration > 0 );
	if ( ! clips.length ) throw new Error( `« ${ name } » ne contient aucune animation.` );
	const base = name.replace( /\.[^.]+$/, '' );
	clips.forEach( ( c, i ) => {

		if ( ! c.name || c.name === 'mixamo.com' || /^Take ?\d*$/i.test( c.name ) || c.name === 'Scene' ) c.name = clips.length > 1 ? `${ base } ${ i + 1 }` : base;

	} );
	return { object, clips };

}

/**
 * Mémorise la pose de repos du rig (à appeler juste après createRig).
 */
export function captureRest( rig ) {

	rig.root.updateMatrixWorld( true );
	for ( const b of rig.bones ) {

		b.userData.restLocalQ = b.quaternion.clone();
		b.userData.restLocalP = b.position.clone();
		b.userData.restWorldQ = b.getWorldQuaternion( new THREE.Quaternion() );
		b.userData.restWorldP = b.getWorldPosition( new THREE.Vector3() );

	}

}

export function resetPose( rig ) {

	for ( const b of rig.bones ) {

		b.quaternion.copy( b.userData.restLocalQ );
		b.position.copy( b.userData.restLocalP );

	}

	rig.root.updateMatrixWorld( true );

}

/**
 * Retarget d'un clip source vers le rig.
 * @returns {THREE.AnimationClip} pistes nommées par uuid des os cibles
 */
export function retargetClip( source, clip, rig, { fps = 30, inPlace = false } = {} ) {

	// --- os source par nom canonique : ceux que le clip anime réellement
	// (un FBX Mixamo « With Skin » peut contenir deux os du même nom)
	const src = {};
	for ( const track of clip.tracks ) {

		const { nodeName } = THREE.PropertyBinding.parseTrackName( track.name );
		const node = THREE.PropertyBinding.findNode( source, nodeName );
		if ( node ) {

			const c = canonicalName( node.name );
			if ( c && ! src[ c ] ) src[ c ] = node;

		}

	}

	// os non animés (bouts : HeadTop_End, Toe_End…) dans la même hiérarchie
	const rootNode = src.Hips || source;
	rootNode.traverse( ( o ) => {

		const c = canonicalName( o.name );
		if ( c && ! src[ c ] && ( o.isBone || /mixamorig/i.test( o.name ) ) ) src[ c ] = o;

	} );

	const mixer = new THREE.AnimationMixer( source );
	const action = mixer.clipAction( clip );
	mixer.stopAllAction();
	source.updateMatrixWorld( true );

	// repos source (avant toute évaluation du clip)
	const SRq = {};
	const SRp = {};
	for ( const [ c, o ] of Object.entries( src ) ) {

		SRq[ c ] = o.getWorldQuaternion( new THREE.Quaternion() );
		SRp[ c ] = o.getWorldPosition( new THREE.Vector3() );

	}

	const targets = rig.bones.map( ( b ) => ( { bone: b, name: b.userData.joint } ) );
	const mapped = targets.filter( ( t ) => src[ t.name ] );
	if ( mapped.length < 5 ) throw new Error( 'Le squelette de cette animation n\'utilise pas les noms Mixamo : impossible de l\'appliquer.' );

	// alignement des directions au repos
	const align = {};
	for ( const t of targets ) {

		align[ t.name ] = new THREE.Quaternion();
		const child = DIR_CHILD[ t.name ];
		if ( ! child || ! src[ t.name ] || ! src[ child ] || ! rig.byName[ child ] ) continue;
		const td = rig.byName[ child ].userData.restWorldP.clone().sub( t.bone.userData.restWorldP ).normalize();
		const sd = SRp[ child ].clone().sub( SRp[ t.name ] ).normalize();
		if ( td.lengthSq() > 0 && sd.lengthSq() > 0 ) align[ t.name ].setFromUnitVectors( td, sd );

	}

	const hipsT = rig.byName.Hips;
	const hipsS = src.Hips;
	const floorS = Math.min( ...Object.values( SRp ).map( ( p ) => p.y ) );
	const floorT = 0;
	const scale = hipsS ? ( hipsT.userData.restWorldP.y - floorT ) / Math.max( 1e-6, SRp.Hips.y - floorS ) : 1;

	const duration = clip.duration;
	const frames = Math.max( 2, Math.round( duration * fps ) + 1 );
	const times = new Float32Array( frames );
	const qTracks = targets.map( () => new Float32Array( frames * 4 ) );
	const hipsPos = new Float32Array( frames * 3 );

	action.play();
	const worldT = new Map();
	const tmpQ = new THREE.Quaternion();
	const delta = new THREE.Quaternion();
	const sw = new THREE.Quaternion();
	const prev = targets.map( () => null );

	for ( let f = 0; f < frames; f ++ ) {

		const t = Math.min( duration, f / fps );
		times[ f ] = t;
		mixer.setTime( t );
		source.updateMatrixWorld( true );
		worldT.clear();

		for ( let i = 0; i < targets.length; i ++ ) {

			const { bone, name } = targets[ i ];
			const parent = bone.parent && bone.parent.isBone ? bone.parent : null;
			const parentW = parent ? worldT.get( parent ) : rig.root.getWorldQuaternion( new THREE.Quaternion() );
			let w;
			const s = src[ name ];
			if ( s ) {

				s.getWorldQuaternion( sw );
				delta.copy( sw ).multiply( tmpQ.copy( SRq[ name ] ).invert() );
				w = delta.clone().multiply( align[ name ] ).multiply( bone.userData.restWorldQ );

			} else {

				w = parentW.clone().multiply( bone.userData.restLocalQ );

			}

			worldT.set( bone, w );
			const local = parentW.clone().invert().multiply( w );
			if ( prev[ i ] && prev[ i ].dot( local ) < 0 ) local.set( - local.x, - local.y, - local.z, - local.w );
			prev[ i ] = local;
			local.toArray( qTracks[ i ], f * 4 );

		}

		if ( hipsS ) {

			const p = hipsS.getWorldPosition( new THREE.Vector3() ).sub( SRp.Hips ).multiplyScalar( scale );
			if ( inPlace ) {

				p.x = 0;
				p.z = 0;

			}

			p.add( hipsT.userData.restWorldP );
			// repère du parent des hanches (racine du rig)
			rig.root.worldToLocal( p );
			p.toArray( hipsPos, f * 3 );

		}

	}

	action.stop();
	mixer.uncacheRoot( source );

	const tracks = [];
	targets.forEach( ( t, i ) => {

		if ( ! src[ t.name ] && ! hasMappedAncestor( t.bone, src ) ) return;
		tracks.push( new THREE.QuaternionKeyframeTrack( `${ t.bone.uuid }.quaternion`, times, qTracks[ i ] ) );

	} );
	if ( hipsS ) tracks.push( new THREE.VectorKeyframeTrack( `${ hipsT.uuid }.position`, times, hipsPos ) );

	const out = new THREE.AnimationClip( clip.name, duration, tracks );
	out.userData = { source: 'retarget', mapped: mapped.length, total: targets.length };
	return out;

}

function hasMappedAncestor( bone, src ) {

	for ( let p = bone.parent; p && p.isBone; p = p.parent ) if ( src[ p.userData.joint ] ) return true;
	return false;

}

/**
 * Animation de test intégrée (pas besoin de fichier Mixamo) : bras, jambes,
 * buste, tête, doigts et, si présents, mâchoire et blendshapes.
 */
export function testClip( rig, morphMeshes = [] ) {

	const duration = 4;
	const fps = 30;
	const frames = duration * fps + 1;
	const times = Float32Array.from( { length: frames }, ( _, i ) => i / fps );
	const tracks = [];
	const X = new THREE.Vector3( 1, 0, 0 ), Y = new THREE.Vector3( 0, 1, 0 ), Z = new THREE.Vector3( 0, 0, 1 );

	// rotation exprimée en axe MONDE, appliquée par-dessus la pose de repos
	const rot = ( name, fn ) => {

		const b = rig.byName[ name ];
		if ( ! b ) return;
		const values = new Float32Array( frames * 4 );
		const rw = b.userData.restWorldQ;
		const inv = rw.clone().invert();
		for ( let f = 0; f < frames; f ++ ) {

			const [ axis, angle ] = fn( times[ f ] / duration * Math.PI * 2, times[ f ] );
			const world = new THREE.Quaternion().setFromAxisAngle( axis, angle );
			const localDelta = inv.clone().multiply( world ).multiply( rw );
			b.userData.restLocalQ.clone().multiply( localDelta ).toArray( values, f * 4 );

		}

		tracks.push( new THREE.QuaternionKeyframeTrack( `${ b.uuid }.quaternion`, times, values ) );

	};

	const S = Math.sin;
	for ( const [ sd, side ] of [ [ 1, 'Left' ], [ - 1, 'Right' ] ] ) {

		rot( `${ side }Arm`, ( a ) => [ Z, sd * ( 0.5 * S( a ) ) ] );
		rot( `${ side }ForeArm`, ( a ) => [ Y, sd * ( 0.6 + 0.6 * S( a * 2 ) ) * 0.8 ] );
		rot( `${ side }UpLeg`, ( a ) => [ X, - 0.45 * Math.max( 0, S( a + ( sd > 0 ? 0 : Math.PI ) ) ) ] );
		rot( `${ side }Leg`, ( a ) => [ X, 0.9 * Math.max( 0, S( a + ( sd > 0 ? 0 : Math.PI ) ) ) ] );
		for ( const f of [ 'Index', 'Middle', 'Ring', 'Pinky' ] ) for ( let i = 1; i <= 3; i ++ ) {

			const b = rig.byName[ `${ side }Hand${ f }${ i }` ];
			if ( ! b ) continue;
			const axis = rig.byName[ `${ side }Hand` ].userData.restWorldQ.clone();
			const bendAxis = new THREE.Vector3( 0, 0, 1 ).applyQuaternion( axis );
			rot( `${ side }Hand${ f }${ i }`, ( a ) => [ bendAxis, - sd * 0.7 * Math.max( 0, S( a * 2 ) ) ] );

		}

	}

	rot( 'Spine1', ( a ) => [ Y, 0.3 * S( a ) ] );
	rot( 'Head', ( a ) => [ X, 0.25 * S( a * 2 ) ] );
	rot( 'Jaw', ( a ) => [ X, 0.3 * Math.max( 0, S( a * 3 ) ) ] );
	rot( 'LeftEyelidUpper', ( a ) => [ X, 0.5 * Math.max( 0, S( a * 4 ) ) ] );
	rot( 'RightEyelidUpper', ( a ) => [ X, 0.5 * Math.max( 0, S( a * 4 ) ) ] );

	for ( const mesh of morphMeshes ) {

		const dict = mesh.morphTargetDictionary;
		if ( ! dict ) continue;
		const n = mesh.morphTargetInfluences.length;
		const values = new Float32Array( frames * n );
		for ( let f = 0; f < frames; f ++ ) {

			const a = times[ f ] / duration * Math.PI * 2;
			const set = ( k, v ) => {

				if ( dict[ k ] !== undefined ) values[ f * n + dict[ k ] ] = v;

			};

			set( 'jawOpen', Math.max( 0, S( a * 3 ) ) );
			set( 'eyeBlinkLeft', Math.max( 0, S( a * 4 ) ) );
			set( 'eyeBlinkRight', Math.max( 0, S( a * 4 ) ) );
			set( 'mouthSmileLeft', Math.max( 0, S( a ) ) );
			set( 'mouthSmileRight', Math.max( 0, S( a ) ) );
			set( 'browInnerUp', Math.max( 0, - S( a ) ) );

		}

		tracks.push( new THREE.NumberKeyframeTrack( `${ mesh.uuid }.morphTargetInfluences`, times, values ) );

	}

	return new THREE.AnimationClip( 'Test du rig', duration, tracks );

}
