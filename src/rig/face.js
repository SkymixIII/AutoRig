/**
 * Rig du visage, à partir de 3 repères (yeux + bouche) :
 *  - blendshapes : shape keys aux noms ARKit (reconnus par Blender, Unity,
 *    Unreal Live Link, les applis de face capture…) ;
 *  - bones : poids des os du visage (mâchoire, paupières, sourcils, lèvres…).
 *
 * Toutes les distances sont exprimées en « s » = écart entre les deux yeux,
 * donc indépendantes de l'échelle du modèle.
 */

const smooth = ( e0, e1, x ) => {

	const t = Math.min( 1, Math.max( 0, ( x - e0 ) / ( e1 - e0 ) ) );
	return t * t * ( 3 - 2 * t );

};

function ellipse( px, py, pz, cx, cy, cz, rx, ry, rz ) {

	const dx = ( px - cx ) / rx, dy = ( py - cy ) / ry, dz = ( pz - cz ) / rz;
	const d2 = dx * dx + dy * dy + dz * dz;
	return d2 < 1 ? ( 1 - d2 ) * ( 1 - d2 ) : 0;

}

/** Fonctions de région (0..1) du visage. */
export function faceRegions( F ) {

	const s = F.s;
	const c = F.center;
	const m = F.mouth;
	const eye = ( sd ) => ( sd > 0 ? F.eyeL : F.eyeR );
	const front = ( z ) => smooth( F.jawPivot.z - 0.3 * s, F.jawPivot.z + 0.25 * s, z );

	const R = {
		lidUp: ( sd ) => ( x, y, z ) => {

			const e = eye( sd );
			return ellipse( x, y, z, e.x, e.y + 0.1 * s, e.z, 0.32 * s, 0.24 * s, 0.35 * s ) * smooth( e.y - 0.03 * s, e.y + 0.01 * s, y ) * front( z );

		},
		lidLow: ( sd ) => ( x, y, z ) => {

			const e = eye( sd );
			return ellipse( x, y, z, e.x, e.y - 0.1 * s, e.z, 0.3 * s, 0.18 * s, 0.35 * s ) * ( 1 - smooth( e.y - 0.01 * s, e.y + 0.03 * s, y ) ) * front( z );

		},
		brow: ( sd ) => ( x, y, z ) => {

			const e = eye( sd );
			return ellipse( x, y, z, e.x, e.y + 0.42 * s, e.z, 0.45 * s, 0.22 * s, 0.5 * s ) * front( z );

		},
		browInner: () => ( x, y, z ) => ellipse( x, y, z, c.x, c.y + 0.42 * s, c.z, 0.32 * s, 0.22 * s, 0.5 * s ) * front( z ),
		browOuter: ( sd ) => ( x, y, z ) => {

			const e = eye( sd );
			return ellipse( x, y, z, e.x + sd * 0.25 * s, e.y + 0.4 * s, e.z, 0.3 * s, 0.22 * s, 0.6 * s ) * front( z );

		},
		cheek: ( sd ) => ( x, y, z ) => {

			const e = eye( sd );
			return ellipse( x, y, z, e.x + sd * 0.1 * s, e.y - 0.55 * s, e.z - 0.05 * s, 0.4 * s, 0.35 * s, 0.5 * s ) * front( z );

		},
		puff: ( sd ) => ( x, y, z ) => ellipse( x, y, z, m.x + sd * 0.5 * s, m.y + 0.1 * s, m.z - 0.25 * s, 0.35 * s, 0.4 * s, 0.45 * s ) * front( z ),
		corner: ( sd ) => ( x, y, z ) => ellipse( x, y, z, m.x + sd * 0.38 * s, m.y, m.z - 0.1 * s, 0.34 * s, 0.26 * s, 0.45 * s ) * front( z ),
		lips: () => ( x, y, z ) => ellipse( x, y, z, m.x, m.y, m.z - 0.05 * s, 0.55 * s, 0.3 * s, 0.4 * s ) * front( z ),
		lipUp: () => ( x, y, z ) => R.lips()( x, y, z ) * smooth( m.y - 0.02 * s, m.y + 0.02 * s, y ),
		lipLow: () => ( x, y, z ) => R.lips()( x, y, z ) * ( 1 - smooth( m.y - 0.02 * s, m.y + 0.02 * s, y ) ),
		noseSide: ( sd ) => ( x, y, z ) => ellipse( x, y, z, c.x + sd * 0.17 * s, c.y - 0.5 * s, c.z, 0.18 * s, 0.2 * s, 0.4 * s ) * front( z ),
		jaw: () => ( x, y, z ) => {

			const below = 1 - smooth( m.y - 0.06 * s, m.y + 0.02 * s, y );
			const lateral = 1 - smooth( 0.95 * s, 1.45 * s, Math.abs( x - c.x ) );
			const bottom = smooth( F.chinTip.y - 0.7 * s, F.chinTip.y - 0.15 * s, y );
			const fz = smooth( F.jawPivot.z - 0.15 * s, F.jawPivot.z + 0.35 * s, z );
			return below * lateral * bottom * fz;

		},
	};
	return R;

}

/**
 * Meshes « globe oculaire » : petits objets séparés autour d'un œil.
 * Ils suivent l'os de l'œil et sont exclus des déformations de paupières.
 * @returns {Array<0|1|-1>} pour chaque mesh : +1 œil gauche, -1 œil droit, 0 sinon
 */
export function detectEyeMeshes( F, meshes ) {

	return meshes.map( ( mesh ) => {

		const p = mesh.positions;
		let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = - Infinity, maxY = - Infinity, maxZ = - Infinity;
		for ( let i = 0; i < p.length; i += 3 ) {

			minX = Math.min( minX, p[ i ] ); maxX = Math.max( maxX, p[ i ] );
			minY = Math.min( minY, p[ i + 1 ] ); maxY = Math.max( maxY, p[ i + 1 ] );
			minZ = Math.min( minZ, p[ i + 2 ] ); maxZ = Math.max( maxZ, p[ i + 2 ] );

		}

		const diag = Math.hypot( maxX - minX, maxY - minY, maxZ - minZ );
		if ( diag > 0.75 * F.s ) return 0;
		const cx = ( minX + maxX ) / 2, cy = ( minY + maxY ) / 2, cz = ( minZ + maxZ ) / 2;
		for ( const [ sd, e ] of [ [ 1, F.eyeL ], [ - 1, F.eyeR ] ] ) {

			if ( Math.hypot( cx - e.x, cy - e.y, cz - e.z ) < 0.45 * F.s ) return sd;

		}

		return 0;

	} );

}

export const ARKIT_SHAPES = [
	'jawOpen', 'jawForward',
	'eyeBlinkLeft', 'eyeBlinkRight', 'eyeWideLeft', 'eyeWideRight', 'eyeSquintLeft', 'eyeSquintRight',
	'browDownLeft', 'browDownRight', 'browInnerUp', 'browOuterUpLeft', 'browOuterUpRight',
	'mouthSmileLeft', 'mouthSmileRight', 'mouthFrownLeft', 'mouthFrownRight',
	'mouthPucker', 'mouthFunnel', 'mouthLeft', 'mouthRight', 'cheekPuff',
	'noseSneerLeft', 'noseSneerRight',
];

/**
 * Génère les shape keys. Renvoie, pour chaque mesh, null (pas touché par le
 * visage) ou { names, deltas: Float32Array[] } (déplacements par sommet).
 */
export function buildBlendshapes( F, meshes ) {

	const R = faceRegions( F );
	const s = F.s;
	const m = F.mouth;
	const eyeMeshes = detectEyeMeshes( F, meshes );
	const jaw = R.jaw();
	const lips = R.lips();
	const cosA = Math.cos( 0.32 ), sinA = Math.sin( 0.32 );

	// chaque shape : (x, y, z, nx, ny, nz, out) → écrit le delta dans out
	const sides = [ [ 1, 'Left' ], [ - 1, 'Right' ] ];
	const defs = {
		jawOpen: ( x, y, z, n, o ) => {

			const w = jaw( x, y, z );
			if ( ! w ) return;
			const py = y - F.jawPivot.y, pz = z - F.jawPivot.z;
			o[ 1 ] = ( py * cosA - pz * sinA - py ) * w;
			o[ 2 ] = ( py * sinA + pz * cosA - pz ) * w;

		},
		jawForward: ( x, y, z, n, o ) => {

			o[ 2 ] = 0.08 * s * jaw( x, y, z );

		},
		browInnerUp: ( x, y, z, n, o ) => {

			o[ 1 ] = 0.13 * s * R.browInner()( x, y, z );

		},
		mouthPucker: ( x, y, z, n, o ) => {

			const w = lips( x, y, z );
			o[ 0 ] = - ( x - m.x ) * 0.5 * w;
			o[ 2 ] = 0.13 * s * w;

		},
		mouthFunnel: ( x, y, z, n, o ) => {

			const w = lips( x, y, z );
			o[ 0 ] = - ( x - m.x ) * 0.3 * w;
			o[ 1 ] = Math.sign( y - m.y ) * 0.08 * s * w;
			o[ 2 ] = 0.1 * s * w;

		},
		mouthLeft: ( x, y, z, n, o ) => {

			o[ 0 ] = 0.15 * s * lips( x, y, z );

		},
		mouthRight: ( x, y, z, n, o ) => {

			o[ 0 ] = - 0.15 * s * lips( x, y, z );

		},
		cheekPuff: ( x, y, z, n, o ) => {

			const w = Math.max( R.puff( 1 )( x, y, z ), R.puff( - 1 )( x, y, z ) );
			o[ 0 ] = n[ 0 ] * 0.15 * s * w;
			o[ 1 ] = n[ 1 ] * 0.15 * s * w;
			o[ 2 ] = n[ 2 ] * 0.15 * s * w;

		},
	};

	for ( const [ sd, S ] of sides ) {

		const eye = sd > 0 ? F.eyeL : F.eyeR;
		const lidUp = R.lidUp( sd ), lidLow = R.lidLow( sd );
		const closedY = eye.y - 0.04 * s;
		defs[ `eyeBlink${ S }` ] = ( x, y, z, n, o ) => {

			const u = lidUp( x, y, z ), l = lidLow( x, y, z );
			o[ 1 ] = ( closedY - y ) * ( u * 0.95 + l * 0.3 );
			o[ 2 ] = 0.06 * s * u * smooth( eye.y - 0.05 * s, eye.y + 0.15 * s, y );

		};

		defs[ `eyeWide${ S }` ] = ( x, y, z, n, o ) => {

			o[ 1 ] = 0.08 * s * lidUp( x, y, z );

		};

		defs[ `eyeSquint${ S }` ] = ( x, y, z, n, o ) => {

			o[ 1 ] = 0.07 * s * lidLow( x, y, z ) + 0.05 * s * R.cheek( sd )( x, y, z );

		};

		defs[ `browDown${ S }` ] = ( x, y, z, n, o ) => {

			const w = R.brow( sd )( x, y, z );
			o[ 0 ] = - sd * 0.03 * s * w;
			o[ 1 ] = - 0.1 * s * w;

		};

		defs[ `browOuterUp${ S }` ] = ( x, y, z, n, o ) => {

			o[ 1 ] = 0.12 * s * R.browOuter( sd )( x, y, z );

		};

		defs[ `mouthSmile${ S }` ] = ( x, y, z, n, o ) => {

			const w = R.corner( sd )( x, y, z );
			o[ 0 ] = sd * 0.14 * s * w;
			o[ 1 ] = 0.12 * s * w;
			o[ 2 ] = - 0.06 * s * w;

		};

		defs[ `mouthFrown${ S }` ] = ( x, y, z, n, o ) => {

			const w = R.corner( sd )( x, y, z );
			o[ 0 ] = sd * 0.03 * s * w;
			o[ 1 ] = - 0.12 * s * w;

		};

		defs[ `noseSneer${ S }` ] = ( x, y, z, n, o ) => {

			o[ 1 ] = 0.07 * s * R.noseSide( sd )( x, y, z );

		};

	}

	const out = [];
	const o = [ 0, 0, 0 ];
	const nrm = [ 0, 0, 0 ];
	meshes.forEach( ( mesh, mi ) => {

		if ( eyeMeshes[ mi ] ) {

			out.push( null );
			return;

		}

		const p = mesh.positions;
		const nn = mesh.normals;
		const count = p.length / 3;
		const deltas = [];
		let any = false;
		for ( const name of ARKIT_SHAPES ) {

			const d = new Float32Array( count * 3 );
			const fn = defs[ name ];
			for ( let i = 0; i < count; i ++ ) {

				o[ 0 ] = o[ 1 ] = o[ 2 ] = 0;
				if ( nn ) {

					nrm[ 0 ] = nn[ i * 3 ]; nrm[ 1 ] = nn[ i * 3 + 1 ]; nrm[ 2 ] = nn[ i * 3 + 2 ];

				}

				fn( p[ i * 3 ], p[ i * 3 + 1 ], p[ i * 3 + 2 ], nrm, o );
				if ( o[ 0 ] || o[ 1 ] || o[ 2 ] ) {

					any = true;
					d[ i * 3 ] = o[ 0 ]; d[ i * 3 + 1 ] = o[ 1 ]; d[ i * 3 + 2 ] = o[ 2 ];

				}

			}

			deltas.push( d );

		}

		out.push( any ? { names: [ ...ARKIT_SHAPES ], deltas } : null );

	} );

	return out;

}

/**
 * Mélange les poids des os du visage avec ceux du corps (pris sur l'os Head).
 * @param joints   joints du squelette (avec .region pour les os du visage)
 * @param meshes   [{ positions, skinIndex, skinWeight }]  (modifiés sur place)
 */
export function applyFaceWeights( F, joints, meshes, { bones = true } = {} ) {

	const R = faceRegions( F );
	const index = Object.fromEntries( joints.map( ( j, i ) => [ j.name, i ] ) );
	const eyeMeshes = detectEyeMeshes( F, meshes );
	const regions = [];
	if ( bones ) {

		regions.push( [ index.Jaw, R.jaw(), 1 ] );
		regions.push( [ index.UpperLip, R.lipUp(), 0.7 ] );
		regions.push( [ index.LowerLip, R.lipLow(), 0.7 ] );
		for ( const [ sd, S ] of [ [ 1, 'Left' ], [ - 1, 'Right' ] ] ) {

			regions.push( [ index[ `${ S }EyelidUpper` ], R.lidUp( sd ), 1 ] );
			regions.push( [ index[ `${ S }EyelidLower` ], R.lidLow( sd ), 1 ] );
			regions.push( [ index[ `${ S }Brow` ], R.brow( sd ), 0.8 ] );
			regions.push( [ index[ `${ S }Cheek` ], R.cheek( sd ), 0.6 ] );
			regions.push( [ index[ `${ S }LipCorner` ], R.corner( sd ), 0.8 ] );

		}

	}

	const headish = new Set( [ index.Head, index.Neck ] );
	meshes.forEach( ( mesh, mi ) => {

		const p = mesh.positions;
		const count = p.length / 3;
		const eyeSide = eyeMeshes[ mi ];
		if ( eyeSide ) {

			const b = index[ eyeSide > 0 ? 'LeftEye' : 'RightEye' ];
			if ( b === undefined ) return;
			for ( let i = 0; i < count; i ++ ) {

				mesh.skinIndex.set( [ b, 0, 0, 0 ], i * 4 );
				mesh.skinWeight.set( [ 1, 0, 0, 0 ], i * 4 );

			}

			return;

		}

		if ( ! regions.length ) return;
		for ( let i = 0; i < count; i ++ ) {

			// seulement là où la tête domine (pas sur une main qui passerait près du visage)
			let headW = 0;
			for ( let k = 0; k < 4; k ++ ) if ( headish.has( mesh.skinIndex[ i * 4 + k ] ) ) headW += mesh.skinWeight[ i * 4 + k ];
			if ( headW < 0.5 ) continue;

			const x = p[ i * 3 ], y = p[ i * 3 + 1 ], z = p[ i * 3 + 2 ];
			const face = [];
			let total = 0;
			for ( const [ b, fn, gain ] of regions ) {

				if ( b === undefined ) continue;
				const w = fn( x, y, z ) * gain;
				if ( w > 0.01 ) {

					face.push( [ b, w ] );
					total += w;

				}

			}

			if ( ! face.length ) continue;
			const scale = total > 1 ? 1 / total : 1;
			const keep = 1 - Math.min( 1, total );
			const entries = [];
			for ( let k = 0; k < 4; k ++ ) {

				const w = mesh.skinWeight[ i * 4 + k ];
				if ( w > 0 ) entries.push( [ mesh.skinIndex[ i * 4 + k ], w * keep ] );

			}

			for ( const [ b, w ] of face ) entries.push( [ b, w * scale ] );
			entries.sort( ( a, b ) => b[ 1 ] - a[ 1 ] );
			const top = entries.slice( 0, 4 );
			const sum = top.reduce( ( a, e ) => a + e[ 1 ], 0 ) || 1;
			for ( let k = 0; k < 4; k ++ ) {

				mesh.skinIndex[ i * 4 + k ] = top[ k ] ? top[ k ][ 0 ] : 0;
				mesh.skinWeight[ i * 4 + k ] = top[ k ] ? top[ k ][ 1 ] / sum : 0;

			}

		}

	} );

}
