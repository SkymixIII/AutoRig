import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeSkin } from '../src/rig/skinCore.js';

/** Tube fermé le long de Y (de 0 à 2), rayon 0.2. */
function tube( rings = 40, seg = 16 ) {

	const p = [];
	const idx = [];
	for ( let r = 0; r <= rings; r ++ ) for ( let s = 0; s < seg; s ++ ) {

		const a = s / seg * Math.PI * 2;
		p.push( Math.cos( a ) * 0.2, r / rings * 2, Math.sin( a ) * 0.2 );

	}

	for ( let r = 0; r < rings; r ++ ) for ( let s = 0; s < seg; s ++ ) {

		const a = r * seg + s, b = r * seg + ( s + 1 ) % seg, c = a + seg, d = b + seg;
		idx.push( a, c, b, b, c, d );

	}

	// bouchons
	const bot = p.length / 3;
	p.push( 0, 0, 0 );
	const top = p.length / 3;
	p.push( 0, 2, 0 );
	for ( let s = 0; s < seg; s ++ ) {

		idx.push( bot, s, ( s + 1 ) % seg );
		idx.push( top, rings * seg + ( s + 1 ) % seg, rings * seg + s );

	}

	return { positions: Float32Array.from( p ), indices: Uint32Array.from( idx ) };

}

test( 'deux os le long d\'un tube : poids normalisés et bien répartis', () => {

	const { positions, indices } = tube();
	const segments = Float32Array.from( [ 0, 0, 0, 0, 1, 0, 0, 1, 0, 0, 2, 0 ] );
	const { skinIndex, skinWeight } = computeSkin( { positions, indices, segments, resolution: 64 } );
	const n = positions.length / 3;
	for ( let v = 0; v < n; v ++ ) {

		const sum = skinWeight[ v * 4 ] + skinWeight[ v * 4 + 1 ] + skinWeight[ v * 4 + 2 ] + skinWeight[ v * 4 + 3 ];
		assert.ok( Math.abs( sum - 1 ) < 1e-4, `somme des poids = ${ sum }` );

	}

	const weightOf = ( v, b ) => {

		let w = 0;
		for ( let k = 0; k < 4; k ++ ) if ( skinIndex[ v * 4 + k ] === b ) w += skinWeight[ v * 4 + k ];
		return w;

	};

	for ( let v = 0; v < n; v ++ ) {

		const y = positions[ v * 3 + 1 ];
		if ( y < 0.5 ) assert.ok( weightOf( v, 0 ) > 0.9, `bas (y=${ y }) → os 0` );
		if ( y > 1.5 ) assert.ok( weightOf( v, 1 ) > 0.9, `haut (y=${ y }) → os 1` );
		if ( Math.abs( y - 1 ) < 0.03 ) assert.ok( weightOf( v, 0 ) > 0.25 && weightOf( v, 1 ) > 0.25, 'mélange à l\'articulation' );

	}

} );
