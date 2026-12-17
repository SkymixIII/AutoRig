import * as THREE from 'three';
import { PREFIX } from './skeleton.js';

/**
 * Prépare le modèle importé pour le rigging : chaque surface devient un mesh
 * simple dont les sommets sont dans le repère monde (pose courante figée),
 * redressé selon l'orientation choisie, posé au sol et centré.
 */
export function prepareModel( source, { rotation = new THREE.Euler(), unitScale = 1 } = {} ) {

	source.updateMatrixWorld( true );
	const fix = new THREE.Matrix4().makeRotationFromEuler( rotation ).multiply( new THREE.Matrix4().makeScale( unitScale, unitScale, unitScale ) );
	const items = [];
	const v = new THREE.Vector3();
	const warnings = [];
	let morphsDropped = 0;
	let wasSkinned = false;

	source.traverseVisible( ( obj ) => {

		if ( ! obj.isMesh || ! obj.geometry || ! obj.geometry.attributes.position ) return;
		const src = obj.geometry;
		const count = src.attributes.position.count;
		if ( src.morphAttributes.position ) morphsDropped ++;
		if ( obj.isSkinnedMesh ) wasSkinned = true;

		const local = new Float32Array( count * 3 );
		for ( let i = 0; i < count; i ++ ) {

			obj.getVertexPosition( i, v );
			v.toArray( local, i * 3 );

		}

		const instances = [];
		if ( obj.isInstancedMesh ) {

			const m = new THREE.Matrix4();
			for ( let k = 0; k < obj.count; k ++ ) {

				obj.getMatrixAt( k, m );
				instances.push( obj.matrixWorld.clone().multiply( m ) );

			}

		} else {

			instances.push( obj.matrixWorld.clone() );

		}

		instances.forEach( ( world, k ) => {

			const matrix = fix.clone().multiply( world );
			const g = new THREE.BufferGeometry();
			const pos = new Float32Array( count * 3 );
			for ( let i = 0; i < count; i ++ ) v.fromArray( local, i * 3 ).applyMatrix4( matrix ).toArray( pos, i * 3 );
			g.setAttribute( 'position', new THREE.BufferAttribute( pos, 3 ) );
			for ( const name of [ 'uv', 'uv1', 'uv2', 'color', 'tangent' ] ) if ( src.attributes[ name ] ) g.setAttribute( name, src.attributes[ name ].clone() );
			if ( src.index ) g.setIndex( src.index.clone() );
			for ( const gr of src.groups ) g.addGroup( gr.start, gr.count, gr.materialIndex );
			if ( matrix.determinant() < 0 ) flipWinding( g );
			g.computeVertexNormals();
			if ( src.attributes.normal && ! obj.isSkinnedMesh && ! src.morphAttributes.position ) {

				// normales d'origine (arêtes dures conservées), tournées dans le nouveau repère
				const nm = new THREE.Matrix3().getNormalMatrix( matrix );
				const n = src.attributes.normal.clone();
				const t = new THREE.Vector3();
				for ( let i = 0; i < n.count; i ++ ) {

					t.fromBufferAttribute( n, i ).applyMatrix3( nm ).normalize();
					n.setXYZ( i, t.x, t.y, t.z );

				}

				g.setAttribute( 'normal', n );

			}

			const mesh = new THREE.Mesh( g, obj.material );
			mesh.name = ( obj.name || 'Mesh' ) + ( instances.length > 1 ? `_${ k }` : '' );
			items.push( mesh );

		} );

	} );

	if ( ! items.length ) throw new Error( 'Aucune surface dans ce modèle.' );

	// au sol, centré en X/Z
	const box = new THREE.Box3();
	items.forEach( ( m ) => {

		m.geometry.computeBoundingBox();
		box.union( m.geometry.boundingBox );

	} );
	const shift = new THREE.Vector3( - ( box.min.x + box.max.x ) / 2, - box.min.y, - ( box.min.z + box.max.z ) / 2 );
	items.forEach( ( m ) => {

		m.geometry.translate( shift.x, shift.y, shift.z );
		m.geometry.computeBoundingBox();
		m.geometry.computeBoundingSphere();

	} );

	if ( morphsDropped ) warnings.push( `${ morphsDropped } mesh(es) avaient des morph targets : elles sont figées (le rig repart d'un mesh propre).` );
	if ( wasSkinned ) warnings.push( 'Le modèle était déjà riggé : son squelette est ignoré, la pose actuelle est figée puis re-riggée.' );

	const group = new THREE.Group();
	group.name = 'Model';
	items.forEach( ( m ) => group.add( m ) );
	return { group, meshes: items, warnings };

}

function flipWinding( g ) {

	if ( g.index ) {

		const a = g.index.array;
		for ( let i = 0; i < a.length; i += 3 ) {

			const t = a[ i + 1 ];
			a[ i + 1 ] = a[ i + 2 ];
			a[ i + 2 ] = t;

		}

	} else {

		for ( const attr of Object.values( g.attributes ) ) {

			const s = attr.itemSize;
			const a = attr.array;
			for ( let i = 0; i < attr.count; i += 3 ) for ( let c = 0; c < s; c ++ ) {

				const t = a[ ( i + 1 ) * s + c ];
				a[ ( i + 1 ) * s + c ] = a[ ( i + 2 ) * s + c ];
				a[ ( i + 2 ) * s + c ] = t;

			}

		}

	}

}

/** Positions et triangles de tous les meshes, concaténés (entrée du skinning). */
export function concatGeometry( meshes ) {

	let nv = 0;
	let ni = 0;
	for ( const m of meshes ) {

		const g = m.geometry;
		nv += g.attributes.position.count;
		ni += g.index ? g.index.count : g.attributes.position.count;

	}

	const positions = new Float32Array( nv * 3 );
	const indices = new Uint32Array( ni );
	const offsets = [];
	let vo = 0;
	let io = 0;
	for ( const m of meshes ) {

		const g = m.geometry;
		const c = g.attributes.position.count;
		positions.set( g.attributes.position.array.subarray( 0, c * 3 ), vo * 3 );
		if ( g.index ) for ( let i = 0; i < g.index.count; i ++ ) indices[ io + i ] = g.index.getX( i ) + vo;
		else for ( let i = 0; i < c; i ++ ) indices[ io + i ] = vo + i;
		offsets.push( vo );
		io += g.index ? g.index.count : c;
		vo += c;

	}

	return { positions, indices, offsets };

}

/**
 * Orientation des os : axe Y local vers l'enfant (convention Mixamo),
 * axe Z vers l'avant du personnage.
 */
export function boneWorldQuaternion( j ) {

	const y = j.tail.clone().sub( j.pos );
	if ( y.lengthSq() < 1e-12 ) y.set( 0, 1, 0 );
	y.normalize();
	const ref = Math.abs( y.z ) < 0.85 ? new THREE.Vector3( 0, 0, 1 ) : new THREE.Vector3( 0, 1, 0 );
	const x = new THREE.Vector3().crossVectors( y, ref ).normalize();
	const z = new THREE.Vector3().crossVectors( x, y ).normalize();
	return new THREE.Quaternion().setFromRotationMatrix( new THREE.Matrix4().makeBasis( x, y, z ) );

}

/**
 * Construit les os Three.js et les SkinnedMesh.
 * @param prepared  résultat de prepareModel
 * @param joints    squelette (buildSkeleton)
 * @param skins     [{ skinIndex, skinWeight }] par mesh (indices = index dans joints)
 * @param shapes    [null | { names, deltas }] par mesh
 */
export function createRig( prepared, joints, skins, shapes = [] ) {

	const bones = [];
	const byName = {};
	const worldQ = joints.map( boneWorldQuaternion );
	joints.forEach( ( j, i ) => {

		const b = new THREE.Bone();
		b.name = PREFIX + j.name;
		b.userData.joint = j.name;
		b.userData.side = j.side || 0;
		const parent = j.parent ? byName[ j.parent ] : null;
		if ( parent ) {

			const pi = joints.findIndex( ( k ) => k.name === j.parent );
			const pq = worldQ[ pi ];
			b.position.copy( j.pos ).sub( joints[ pi ].pos ).applyQuaternion( pq.clone().invert() );
			b.quaternion.copy( pq.clone().invert().multiply( worldQ[ i ] ) );
			parent.add( b );

		} else {

			b.position.copy( j.pos );
			b.quaternion.copy( worldQ[ i ] );

		}

		bones.push( b );
		byName[ j.name ] = b;

	} );

	const root = new THREE.Group();
	root.name = 'AutoRig';
	const rootBone = bones[ 0 ];
	root.add( rootBone );
	root.updateMatrixWorld( true );
	const skeleton = new THREE.Skeleton( bones );

	const skinned = prepared.meshes.map( ( m, mi ) => {

		const g = m.geometry.clone();
		g.setAttribute( 'skinIndex', new THREE.Uint16BufferAttribute( skins[ mi ].skinIndex, 4 ) );
		g.setAttribute( 'skinWeight', new THREE.Float32BufferAttribute( skins[ mi ].skinWeight, 4 ) );
		const sh = shapes[ mi ];
		if ( sh ) {

			g.morphAttributes.position = sh.deltas.map( ( d, k ) => {

				const a = new THREE.Float32BufferAttribute( d, 3 );
				a.name = sh.names[ k ];
				return a;

			} );
			g.morphTargetsRelative = true;

		}

		const sm = new THREE.SkinnedMesh( g, m.material );
		sm.name = m.name;
		if ( sh ) {

			sm.updateMorphTargets();
			sm.morphTargetDictionary = Object.fromEntries( sh.names.map( ( n, k ) => [ n, k ] ) );
			sm.morphTargetInfluences = new Array( sh.names.length ).fill( 0 );

		}

		sm.frustumCulled = false;
		root.add( sm );
		sm.bind( skeleton, new THREE.Matrix4() );
		return sm;

	} );

	return { root, skeleton, bones, byName, skinned };

}
