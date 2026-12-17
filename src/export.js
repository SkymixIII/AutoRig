import * as THREE from 'three';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { extractScene, shininessToRoughness } from './io/sceneData.js';
import { writeFBX } from './io/fbx.js';
import { resetPose } from './rig/retarget.js';

/**
 * Export du personnage riggé.
 *  - GLB : squelette + skin + morph targets (noms gardés : shape keys dans
 *    Blender) + animations.
 *  - FBX 7.4 binaire : squelette « mixamorig: », skin, bind pose, blendshapes,
 *    animations (une AnimationStack par clip). Uploadable sur Mixamo.
 */

export async function exportGLB( rig, clips, baseName ) {

	resetPose( rig );
	const restore = toStandardMaterials( rig.skinned );
	try {

		const result = await new GLTFExporter().parseAsync( rig.root, { binary: true, animations: clips, onlyVisible: true } );
		return { name: `${ baseName }.glb`, data: new Uint8Array( result ) };

	} finally {

		restore();

	}

}

export async function exportFBX( rig, clips, baseName ) {

	resetPose( rig );
	for ( const m of rig.skinned ) if ( m.morphTargetInfluences ) m.morphTargetInfluences.fill( 0 );
	const data = await extractScene( rig.root );
	if ( data.meshes.length !== rig.skinned.length ) throw new Error( 'Export FBX : correspondance des meshes impossible.' );

	const index = new Map( rig.bones.map( ( b, i ) => [ b, i ] ) );
	const euler = new THREE.Euler();
	const bones = rig.bones.map( ( b ) => {

		// FBX « XYZ » = rotation X puis Y puis Z  ⇔  ordre « ZYX » de Three.js
		euler.setFromQuaternion( b.userData.restLocalQ, 'ZYX' );
		const world = new THREE.Matrix4().compose( b.userData.restWorldP, b.userData.restWorldQ, new THREE.Vector3( 1, 1, 1 ) );
		return {
			name: b.name,
			parent: b.parent && b.parent.isBone ? index.get( b.parent ) : - 1,
			t: b.userData.restLocalP.toArray(),
			r: [ euler.x, euler.y, euler.z ].map( THREE.MathUtils.radToDeg ),
			world: world.elements.slice(),
			inverseWorld: world.clone().invert().elements.slice(),
		};

	} );

	const skins = rig.skinned.map( ( m ) => ( {
		skinIndex: m.geometry.attributes.skinIndex.array,
		skinWeight: m.geometry.attributes.skinWeight.array,
	} ) );

	const shapes = rig.skinned.map( ( m ) => {

		const list = m.geometry.morphAttributes.position;
		if ( ! list || ! list.length ) return null;
		const names = Object.keys( m.morphTargetDictionary ).sort( ( a, b ) => m.morphTargetDictionary[ a ] - m.morphTargetDictionary[ b ] );
		return { names, deltas: list.map( ( a ) => a.array ) };

	} );

	const byUuid = new Map( rig.bones.map( ( b, i ) => [ b.uuid, i ] ) );
	const animations = clips.map( ( clip ) => {

		const tracks = new Map();
		for ( const track of clip.tracks ) {

			const [ uuid, prop ] = track.name.split( '.' );
			const bi = byUuid.get( uuid );
			if ( bi === undefined ) continue; // pistes de blendshapes : non exportées en FBX
			if ( ! tracks.has( bi ) ) tracks.set( bi, { bone: bi, times: track.times, rot: null, pos: null } );
			const entry = tracks.get( bi );
			const n = track.times.length;
			if ( prop === 'quaternion' ) {

				entry.times = track.times;
				entry.rot = quaternionsToEuler( track.values, n );

			} else if ( prop === 'position' ) {

				entry.pos = track.values;

			}

		}

		// translation et rotation doivent partager la même grille de temps
		for ( const e of tracks.values() ) {

			if ( e.pos && e.rot && e.pos.length !== e.rot.length ) e.pos = null;

		}

		return { name: clip.name, duration: clip.duration, tracks: [ ...tracks.values() ] };

	} );

	const files = writeFBX( data, baseName, { bones, skins, shapes, animations } );
	return files[ 0 ];

}

function quaternionsToEuler( values, n ) {

	const out = new Float32Array( n * 3 );
	const q = new THREE.Quaternion();
	const e = new THREE.Euler();
	const prev = [ 0, 0, 0 ];
	for ( let f = 0; f < n; f ++ ) {

		q.fromArray( values, f * 4 );
		e.setFromQuaternion( q, 'ZYX' );
		const a = [ e.x, e.y, e.z ].map( THREE.MathUtils.radToDeg );
		for ( let k = 0; k < 3; k ++ ) {

			// continuité des angles (pas de saut de 360°)
			if ( f > 0 ) while ( a[ k ] - prev[ k ] > 180 ) a[ k ] -= 360;
			if ( f > 0 ) while ( a[ k ] - prev[ k ] < - 180 ) a[ k ] += 360;
			prev[ k ] = a[ k ];
			out[ f * 3 + k ] = a[ k ];

		}

	}

	return out;

}

/** Matériaux Phong / Lambert → PBR le temps de l'export glTF (puis restaurés). */
function toStandardMaterials( meshes ) {

	const cache = new Map();
	const saved = meshes.map( ( m ) => m.material );
	const convert = ( m ) => {

		if ( ! m || m.isMeshStandardMaterial || m.isMeshBasicMaterial ) return m;
		if ( cache.has( m ) ) return cache.get( m );
		const s = new THREE.MeshStandardMaterial();
		s.name = m.name;
		for ( const key of [ 'map', 'normalMap', 'emissiveMap', 'alphaMap', 'aoMap', 'opacity', 'transparent', 'alphaTest', 'side', 'vertexColors', 'emissiveIntensity' ] ) {

			if ( m[ key ] !== undefined ) s[ key ] = m[ key ];

		}

		if ( m.color ) s.color.copy( m.color );
		if ( m.emissive ) s.emissive.copy( m.emissive );
		s.roughness = m.shininess !== undefined ? shininessToRoughness( m.shininess ) : 1;
		s.metalness = 0;
		cache.set( m, s );
		return s;

	};

	meshes.forEach( ( m ) => {

		m.material = Array.isArray( m.material ) ? m.material.map( convert ) : convert( m.material );

	} );
	return () => meshes.forEach( ( m, i ) => {

		m.material = saved[ i ];

	} );

}
