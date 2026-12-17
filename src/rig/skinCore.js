/**
 * Skinning automatique « geodesic voxel binding » (principe de Dionne & de Lasa,
 * utilisé par Maya) :
 *
 *  1. le mesh est voxelisé (surface + intérieur, petits trous refermés) ;
 *  2. pour chaque os, on calcule la distance GÉODÉSIQUE à travers le volume du
 *     personnage (Dijkstra sur les voxels) : une main posée contre la cuisse
 *     n'est donc pas « proche » de la cuisse, il faut remonter par le bras ;
 *  3. poids = 1 / distance^p sur les os les plus proches, lissés sur la
 *     surface puis réduits aux 4 meilleures influences (limite GPU / glTF / FBX).
 *
 * Code pur (pas de DOM ni de Three.js) : tourne dans un Web Worker et sous Node.
 */

const SQRT2 = Math.SQRT2;
const SQRT3 = Math.sqrt( 3 );

export function computeSkin( { positions, indices, segments, resolution = 128, power = 4, smoothIterations = 3, onProgress = () => {} } ) {

	const N = positions.length / 3;
	const B = segments.length / 6;

	// --- Grille -----------------------------------------------------------------
	let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = - Infinity, maxY = - Infinity, maxZ = - Infinity;
	for ( let i = 0; i < N; i ++ ) {

		const x = positions[ i * 3 ], y = positions[ i * 3 + 1 ], z = positions[ i * 3 + 2 ];
		if ( x < minX ) minX = x; if ( x > maxX ) maxX = x;
		if ( y < minY ) minY = y; if ( y > maxY ) maxY = y;
		if ( z < minZ ) minZ = z; if ( z > maxZ ) maxZ = z;

	}

	const height = maxY - minY;
	const h = Math.max( maxX - minX, maxY - minY, maxZ - minZ ) / resolution;
	const pad = 3;
	const ox = minX - pad * h, oy = minY - pad * h, oz = minZ - pad * h;
	const nx = Math.ceil( ( maxX - minX ) / h ) + 2 * pad + 1;
	const ny = Math.ceil( ( maxY - minY ) / h ) + 2 * pad + 1;
	const nz = Math.ceil( ( maxZ - minZ ) / h ) + 2 * pad + 1;
	const nxy = nx * ny;
	const total = nxy * nz;
	const cell = ( x, y, z ) => {

		const i = Math.min( nx - 1, Math.max( 0, Math.floor( ( x - ox ) / h ) ) );
		const j = Math.min( ny - 1, Math.max( 0, Math.floor( ( y - oy ) / h ) ) );
		const k = Math.min( nz - 1, Math.max( 0, Math.floor( ( z - oz ) / h ) ) );
		return i + j * nx + k * nxy;

	};

	// --- 1. Surface -------------------------------------------------------------
	onProgress( 0.02, 'Voxelisation…' );
	const surface = new Uint8Array( total );
	const T = indices.length / 3;
	for ( let t = 0; t < T; t ++ ) {

		const a = indices[ t * 3 ] * 3, b = indices[ t * 3 + 1 ] * 3, c = indices[ t * 3 + 2 ] * 3;
		const ax = positions[ a ], ay = positions[ a + 1 ], az = positions[ a + 2 ];
		const bx = positions[ b ] - ax, by = positions[ b + 1 ] - ay, bz = positions[ b + 2 ] - az;
		const cx = positions[ c ] - ax, cy = positions[ c + 1 ] - ay, cz = positions[ c + 2 ] - az;
		const e = Math.max( Math.hypot( bx, by, bz ), Math.hypot( cx, cy, cz ), Math.hypot( bx - cx, by - cy, bz - cz ) );
		const n = Math.max( 1, Math.ceil( e / ( h * 0.5 ) ) );
		for ( let i = 0; i <= n; i ++ ) for ( let j = 0; i + j <= n; j ++ ) {

			const u = i / n, v = j / n;
			surface[ cell( ax + bx * u + cx * v, ay + by * u + cy * v, az + bz * u + cz * v ) ] = 1;

		}

	}

	// --- 2. Volume : fermeture (dilatation) puis remplissage de l'extérieur ------
	onProgress( 0.08, 'Remplissage du volume…' );
	const shell = new Uint8Array( total );
	for ( let k = 1; k < nz - 1; k ++ ) for ( let j = 1; j < ny - 1; j ++ ) for ( let i = 1; i < nx - 1; i ++ ) {

		const id = i + j * nx + k * nxy;
		if ( ! surface[ id ] ) continue;
		for ( let dz = - 1; dz <= 1; dz ++ ) for ( let dy = - 1; dy <= 1; dy ++ ) for ( let dx = - 1; dx <= 1; dx ++ ) shell[ id + dx + dy * nx + dz * nxy ] = 1;

	}

	const outside = new Uint8Array( total );
	const stack = new Int32Array( total );
	let sp = 0;
	stack[ sp ++ ] = 0;
	outside[ 0 ] = 1;
	while ( sp ) {

		const id = stack[ -- sp ];
		const i = id % nx, j = ( ( id / nx ) | 0 ) % ny, k = ( id / nxy ) | 0;
		const push = ( n ) => {

			if ( ! outside[ n ] && ! shell[ n ] ) {

				outside[ n ] = 1;
				stack[ sp ++ ] = n;

			}

		};

		if ( i > 0 ) push( id - 1 ); if ( i < nx - 1 ) push( id + 1 );
		if ( j > 0 ) push( id - nx ); if ( j < ny - 1 ) push( id + nx );
		if ( k > 0 ) push( id - nxy ); if ( k < nz - 1 ) push( id + nxy );

	}

	const solidId = new Int32Array( total ).fill( - 1 );
	let S = 0;
	for ( let id = 0; id < total; id ++ ) if ( ! outside[ id ] ) solidId[ id ] = S ++;
	const solidCell = new Int32Array( S );
	for ( let id = 0; id < total; id ++ ) if ( solidId[ id ] >= 0 ) solidCell[ solidId[ id ] ] = id;

	// voisinage 26
	const OFF = [];
	const COST = [];
	for ( let dz = - 1; dz <= 1; dz ++ ) for ( let dy = - 1; dy <= 1; dy ++ ) for ( let dx = - 1; dx <= 1; dx ++ ) {

		const m = Math.abs( dx ) + Math.abs( dy ) + Math.abs( dz );
		if ( m === 0 ) continue;
		OFF.push( dx + dy * nx + dz * nxy );
		COST.push( h * ( m === 1 ? 1 : m === 2 ? SQRT2 : SQRT3 ) );

	}

	// voxel solide de chaque sommet
	const vertexSolid = new Int32Array( N );
	for ( let v = 0; v < N; v ++ ) {

		const id = cell( positions[ v * 3 ], positions[ v * 3 + 1 ], positions[ v * 3 + 2 ] );
		let s = solidId[ id ];
		if ( s < 0 ) for ( let o = 0; o < OFF.length && s < 0; o ++ ) {

			const n = id + OFF[ o ];
			if ( n >= 0 && n < total ) s = solidId[ n ];

		}

		vertexSolid[ v ] = s;

	}

	// --- 3. Distances géodésiques par os ------------------------------------------
	const K = 6;
	const nearD = new Float32Array( N * K ).fill( Infinity );
	const nearB = new Int16Array( N * K ).fill( - 1 );
	const dist = new Float32Array( S ).fill( Infinity );
	const done = new Uint8Array( S );
	const touched = new Int32Array( S );
	const heap = new MinHeap( S );
	const cap = Math.max( 0.3 * height, 8 * h );

	const segDist = ( px, py, pz, s ) => {

		const ax = segments[ s * 6 ], ay = segments[ s * 6 + 1 ], az = segments[ s * 6 + 2 ];
		const bx = segments[ s * 6 + 3 ] - ax, by = segments[ s * 6 + 4 ] - ay, bz = segments[ s * 6 + 5 ] - az;
		const l2 = bx * bx + by * by + bz * bz;
		let t = l2 > 0 ? ( ( px - ax ) * bx + ( py - ay ) * by + ( pz - az ) * bz ) / l2 : 0;
		t = Math.max( 0, Math.min( 1, t ) );
		return Math.hypot( px - ax - bx * t, py - ay - by * t, pz - az - bz * t );

	};

	const center = ( id, out ) => {

		out[ 0 ] = ox + ( id % nx + 0.5 ) * h;
		out[ 1 ] = oy + ( ( ( id / nx ) | 0 ) % ny + 0.5 ) * h;
		out[ 2 ] = oz + ( ( ( id / nxy ) | 0 ) + 0.5 ) * h;
		return out;

	};

	const c3 = [ 0, 0, 0 ];
	for ( let b = 0; b < B; b ++ ) {

		onProgress( 0.12 + 0.7 * b / B, `Distances géodésiques (os ${ b + 1 }/${ B })…` );
		let nt = 0;
		const seed = ( s ) => {

			if ( s < 0 ) return;
			center( solidCell[ s ], c3 );
			const d = Math.fround( segDist( c3[ 0 ], c3[ 1 ], c3[ 2 ], b ) );
			if ( d < dist[ s ] ) {

				if ( dist[ s ] === Infinity ) touched[ nt ++ ] = s;
				dist[ s ] = d;
				heap.push( s, d );

			}

		};

		const ax = segments[ b * 6 ], ay = segments[ b * 6 + 1 ], az = segments[ b * 6 + 2 ];
		const sx = segments[ b * 6 + 3 ] - ax, sy = segments[ b * 6 + 4 ] - ay, sz = segments[ b * 6 + 5 ] - az;
		const steps = Math.max( 1, Math.ceil( Math.hypot( sx, sy, sz ) / ( h * 0.5 ) ) );
		for ( let i = 0; i <= steps; i ++ ) {

			const id = cell( ax + sx * i / steps, ay + sy * i / steps, az + sz * i / steps );
			seed( solidId[ id ] );
			for ( let o = 0; o < OFF.length; o ++ ) {

				const n = id + OFF[ o ];
				if ( n >= 0 && n < total ) seed( solidId[ n ] );

			}

		}

		if ( nt === 0 ) {

			// os hors du volume : on part des voxels solides les plus proches
			const id = cell( ax + sx / 2, ay + sy / 2, az + sz / 2 );
			const i0 = id % nx, j0 = ( ( id / nx ) | 0 ) % ny, k0 = ( id / nxy ) | 0;
			for ( let r = 1; r < 12 && nt === 0; r ++ ) {

				for ( let k = Math.max( 0, k0 - r ); k <= Math.min( nz - 1, k0 + r ); k ++ ) for ( let j = Math.max( 0, j0 - r ); j <= Math.min( ny - 1, j0 + r ); j ++ ) for ( let i = Math.max( 0, i0 - r ); i <= Math.min( nx - 1, i0 + r ); i ++ ) seed( solidId[ i + j * nx + k * nxy ] );

			}

		}

		while ( heap.size ) {

			const s = heap.pop();
			const d = heap.lastKey;
			if ( done[ s ] ) continue; // entrée périmée
			done[ s ] = 1;
			if ( d > cap ) break;
			const id = solidCell[ s ];
			for ( let o = 0; o < OFF.length; o ++ ) {

				const n = id + OFF[ o ];
				if ( n < 0 || n >= total ) continue;
				const sn = solidId[ n ];
				if ( sn < 0 || done[ sn ] ) continue;
				const nd = Math.fround( d + COST[ o ] );
				if ( nd < dist[ sn ] ) {

					if ( dist[ sn ] === Infinity ) touched[ nt ++ ] = sn;
					dist[ sn ] = nd;
					heap.push( sn, nd );

				}

			}

		}

		heap.clear();

		for ( let v = 0; v < N; v ++ ) {

			const s = vertexSolid[ v ];
			if ( s < 0 ) continue;
			const d = dist[ s ];
			if ( d === Infinity ) continue;
			// insertion dans les K plus proches
			const base = v * K;
			if ( d >= nearD[ base + K - 1 ] ) continue;
			let p = K - 1;
			while ( p > 0 && nearD[ base + p - 1 ] > d ) {

				nearD[ base + p ] = nearD[ base + p - 1 ];
				nearB[ base + p ] = nearB[ base + p - 1 ];
				p --;

			}

			nearD[ base + p ] = d;
			nearB[ base + p ] = b;

		}

		for ( let i = 0; i < nt; i ++ ) {

			dist[ touched[ i ] ] = Infinity;
			done[ touched[ i ] ] = 0;

		}

	}

	// --- 4. Poids bruts --------------------------------------------------------------
	onProgress( 0.84, 'Calcul des poids…' );
	const W = 8; // influences gardées pendant le lissage
	const wB = new Int16Array( N * W ).fill( - 1 );
	const wW = new Float32Array( N * W );
	const floorD = h * 0.75;
	for ( let v = 0; v < N; v ++ ) {

		const base = v * K;
		const dmin = nearD[ base ];
		if ( dmin === Infinity ) {

			// rien dans le rayon : os le plus proche à vol d'oiseau
			let best = 0;
			let bd = Infinity;
			for ( let b = 0; b < B; b ++ ) {

				const d = segDist( positions[ v * 3 ], positions[ v * 3 + 1 ], positions[ v * 3 + 2 ], b );
				if ( d < bd ) {

					bd = d;
					best = b;

				}

			}

			wB[ v * W ] = best;
			wW[ v * W ] = 1;
			continue;

		}

		let sum = 0;
		for ( let k = 0; k < K; k ++ ) {

			const d = nearD[ base + k ];
			if ( d === Infinity || d > dmin * 2.5 + 2 * h ) break;
			const w = 1 / Math.pow( Math.max( d, floorD ), power );
			wB[ v * W + k ] = nearB[ base + k ];
			wW[ v * W + k ] = w;
			sum += w;

		}

		for ( let k = 0; k < W; k ++ ) wW[ v * W + k ] /= sum;

	}

	// --- 5. Lissage sur la surface (sommets soudés par position) -----------------------
	onProgress( 0.9, 'Lissage des poids…' );
	const weld = weldVertices( positions, h * 0.02 );
	const G = weld.count;
	const rep = weld.rep; // sommet représentatif de chaque groupe
	const neighbors = buildAdjacency( indices, weld.map, G );
	let gB = new Int16Array( G * W ).fill( - 1 );
	let gW = new Float32Array( G * W );
	for ( let g = 0; g < G; g ++ ) {

		gB.set( wB.subarray( rep[ g ] * W, rep[ g ] * W + W ), g * W );
		gW.set( wW.subarray( rep[ g ] * W, rep[ g ] * W + W ), g * W );

	}

	const acc = new Map();
	for ( let it = 0; it < smoothIterations; it ++ ) {

		const nB = new Int16Array( G * W ).fill( - 1 );
		const nW = new Float32Array( G * W );
		for ( let g = 0; g < G; g ++ ) {

			acc.clear();
			const addAll = ( src, f ) => {

				for ( let k = 0; k < W; k ++ ) {

					const b = gB[ src * W + k ];
					if ( b < 0 ) break;
					acc.set( b, ( acc.get( b ) || 0 ) + gW[ src * W + k ] * f );

				}

			};

			const start = neighbors.offsets[ g ];
			const end = neighbors.offsets[ g + 1 ];
			const deg = end - start;
			addAll( g, deg ? 0.5 : 1 );
			for ( let e = start; e < end; e ++ ) addAll( neighbors.list[ e ], 0.5 / deg );
			writeTop( acc, nB, nW, g, W );

		}

		gB = nB;
		gW = nW;

	}

	// --- 6. 4 influences par sommet ----------------------------------------------------
	const skinIndex = new Uint16Array( N * 4 );
	const skinWeight = new Float32Array( N * 4 );
	for ( let v = 0; v < N; v ++ ) {

		const g = weld.map[ v ];
		let sum = 0;
		for ( let k = 0; k < 4; k ++ ) {

			const b = gB[ g * W + k ];
			if ( b < 0 ) break;
			skinIndex[ v * 4 + k ] = b;
			skinWeight[ v * 4 + k ] = gW[ g * W + k ];
			sum += gW[ g * W + k ];

		}

		if ( sum > 0 ) for ( let k = 0; k < 4; k ++ ) skinWeight[ v * 4 + k ] /= sum;
		else skinWeight[ v * 4 ] = 1;

	}

	onProgress( 1, 'Terminé' );
	return { skinIndex, skinWeight, stats: { voxels: S, voxelSize: h, grid: [ nx, ny, nz ] } };

}

function writeTop( acc, outB, outW, g, W ) {

	const entries = [ ...acc.entries() ].sort( ( a, b ) => b[ 1 ] - a[ 1 ] ).slice( 0, W );
	let sum = 0;
	for ( const [ , w ] of entries ) sum += w;
	entries.forEach( ( [ b, w ], k ) => {

		outB[ g * W + k ] = b;
		outW[ g * W + k ] = w / sum;

	} );

}

/** Soude les sommets à la même position (coutures UV / normales). */
export function weldVertices( positions, tolerance ) {

	const N = positions.length / 3;
	const map = new Int32Array( N );
	const keys = new Map();
	const rep = [];
	const q = 1 / Math.max( tolerance, 1e-9 );
	for ( let v = 0; v < N; v ++ ) {

		const key = Math.round( positions[ v * 3 ] * q ) + ',' + Math.round( positions[ v * 3 + 1 ] * q ) + ',' + Math.round( positions[ v * 3 + 2 ] * q );
		let g = keys.get( key );
		if ( g === undefined ) {

			g = rep.length;
			keys.set( key, g );
			rep.push( v );

		}

		map[ v ] = g;

	}

	return { map, rep: Int32Array.from( rep ), count: rep.length };

}

/** Adjacence (CSR) entre groupes soudés à partir des triangles. */
export function buildAdjacency( indices, map, G ) {

	const sets = Array.from( { length: G }, () => new Set() );
	for ( let t = 0; t < indices.length; t += 3 ) {

		const a = map[ indices[ t ] ], b = map[ indices[ t + 1 ] ], c = map[ indices[ t + 2 ] ];
		if ( a !== b ) { sets[ a ].add( b ); sets[ b ].add( a ); }
		if ( b !== c ) { sets[ b ].add( c ); sets[ c ].add( b ); }
		if ( a !== c ) { sets[ a ].add( c ); sets[ c ].add( a ); }

	}

	const offsets = new Int32Array( G + 1 );
	for ( let g = 0; g < G; g ++ ) offsets[ g + 1 ] = offsets[ g ] + sets[ g ].size;
	const list = new Int32Array( offsets[ G ] );
	for ( let g = 0; g < G; g ++ ) {

		let o = offsets[ g ];
		for ( const n of sets[ g ] ) list[ o ++ ] = n;

	}

	return { offsets, list };

}

/** Tas binaire (clés flottantes) pour Dijkstra. */
class MinHeap {

	constructor( capacity ) {

		this.ids = new Int32Array( Math.max( 16, capacity * 2 ) );
		this.keys = new Float32Array( this.ids.length );
		this.size = 0;
		this.lastKey = 0;

	}

	clear() {

		this.size = 0;

	}

	push( id, key ) {

		if ( this.size >= this.ids.length ) {

			const ids = new Int32Array( this.ids.length * 2 );
			const keys = new Float32Array( this.ids.length * 2 );
			ids.set( this.ids );
			keys.set( this.keys );
			this.ids = ids;
			this.keys = keys;

		}

		let i = this.size ++;
		const ids = this.ids, keys = this.keys;
		while ( i > 0 ) {

			const p = ( i - 1 ) >> 1;
			if ( keys[ p ] <= key ) break;
			ids[ i ] = ids[ p ];
			keys[ i ] = keys[ p ];
			i = p;

		}

		ids[ i ] = id;
		keys[ i ] = key;

	}

	pop() {

		const ids = this.ids, keys = this.keys;
		const top = ids[ 0 ];
		this.lastKey = keys[ 0 ];
		const n = -- this.size;
		if ( n > 0 ) {

			const id = ids[ n ], key = keys[ n ];
			let i = 0;
			for ( ;; ) {

				let c = 2 * i + 1;
				if ( c >= n ) break;
				if ( c + 1 < n && keys[ c + 1 ] < keys[ c ] ) c ++;
				if ( keys[ c ] >= key ) break;
				ids[ i ] = ids[ c ];
				keys[ i ] = keys[ c ];
				i = c;

			}

			ids[ i ] = id;
			keys[ i ] = key;

		}

		return top;

	}

}
