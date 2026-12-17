import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFBX } from '../src/io/fbx.js';

test( 'FBX riggé : en-tête binaire, os, skin, blendshapes et animation', () => {

	const mesh = {
		name: 'Body',
		positions: Float32Array.from( [ 0, 0, 0, 1, 0, 0, 0, 1, 0 ] ),
		normals: Float32Array.from( [ 0, 0, 1, 0, 0, 1, 0, 0, 1 ] ),
		uvs: null, colors: null,
		groups: [ { material: 0, indices: Uint32Array.from( [ 0, 1, 2 ] ) } ],
	};
	const material = { name: 'M', color: [ 1, 1, 1 ], emissive: [ 0, 0, 0 ], specular: [ 0, 0, 0 ], shininess: 10, opacity: 1, metalness: 0, map: - 1, normalMap: - 1, emissiveMap: - 1, alphaMap: - 1 };
	const I = [ 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1 ];
	const rig = {
		bones: [ { name: 'mixamorig:Hips', parent: - 1, t: [ 0, 0, 0 ], r: [ 0, 0, 0 ], world: I, inverseWorld: I } ],
		skins: [ { skinIndex: new Uint16Array( 12 ), skinWeight: Float32Array.from( [ 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0 ] ) } ],
		shapes: [ { names: [ 'jawOpen' ], deltas: [ Float32Array.from( [ 0, 0, 0, 0, 0.1, 0, 0, 0, 0 ] ) ] } ],
		animations: [ { name: 'clip', duration: 1, tracks: [ { bone: 0, times: Float32Array.from( [ 0, 1 ] ), rot: Float32Array.from( [ 0, 0, 0, 0, 90, 0 ] ), pos: null } ] } ],
	};
	const [ file ] = writeFBX( { meshes: [ mesh ], materials: [ material ], textures: [] }, 'test', rig );
	const head = new TextDecoder().decode( file.data.subarray( 0, 20 ) );
	assert.equal( head, 'Kaydara FBX Binary  ' );
	const text = new TextDecoder( 'latin1' ).decode( file.data );
	for ( const s of [ 'LimbNode', 'mixamorig:Hips', 'Cluster', 'BindPose', 'BlendShapeChannel', 'jawOpen', 'AnimationStack', 'AnimationCurve' ] ) assert.ok( text.includes( s ), s );

} );
