import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { fuse } from '../src/mocap/capture.js';

test( 'fusion de deux caméras : la profondeur vient de la caméra de côté', () => {

	const truth = Array.from( { length: 33 }, ( _, i ) => ( { x: Math.sin( i ), y: Math.cos( i ), z: ( i % 5 ) * 0.1, v: 1 } ) );
	// caméra 1 (face) : profondeur fausse ; caméra 2 (côté, lacet 90°) : x faux (= sa profondeur)
	const front = truth.map( ( p ) => ( { ...p, z: p.z + 0.3 } ) );
	const side = truth.map( ( p ) => ( { ...p, x: p.x + 0.3 } ) );
	const cam = ( world, yaw ) => ( { last: { world }, axis: () => new THREE.Vector3( 0, 0, 1 ).applyAxisAngle( new THREE.Vector3( 0, 1, 0 ), yaw ) } );
	const out = fuse( [ cam( front, 0 ), cam( side, Math.PI / 2 ) ] );
	for ( let i = 0; i < 33; i ++ ) {

		assert.ok( Math.abs( out[ i ].x - truth[ i ].x ) < 0.06, `x ${ i }` );
		assert.ok( Math.abs( out[ i ].z - truth[ i ].z ) < 0.06, `z ${ i }` );

	}

} );
