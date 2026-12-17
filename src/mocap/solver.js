import * as THREE from 'three';

/**
 * Pilotage du rig à partir des points du corps détectés (MediaPipe Pose,
 * 33 points) et, en option, des mains (21 points chacune).
 *
 * Les points sont déjà dans le repère du personnage : Y vers le haut, le perso
 * regarde vers +Z, sa gauche est en +X (la personne filmée fait face à la
 * caméra : elle lève le bras gauche, le perso lève son bras gauche).
 *
 *  - bassin, colonne, tête : repères orthonormés (ligne des hanches / des
 *    épaules / des oreilles) → rotation complète, torsion comprise ;
 *  - membres et doigts : chaque os est tourné au plus court pour pointer vers
 *    l'articulation suivante, en partant de la pose de son parent ;
 *  - mains : rotation + torsion (axe index → auriculaire).
 */

export const MP = {
	nose: 0, earL: 7, earR: 8, shL: 11, shR: 12, elL: 13, elR: 14, wrL: 15, wrR: 16,
	pinkyL: 17, pinkyR: 18, indexL: 19, indexR: 20, hipL: 23, hipR: 24, kneeL: 25, kneeR: 26,
	ankleL: 27, ankleR: 28, heelL: 29, heelR: 30, footL: 31, footR: 32,
};

const MIN_VIS = 0.45;
const _v = new THREE.Vector3();

const vec = ( p ) => new THREE.Vector3( p.x, p.y, p.z );
const ok = ( ...ps ) => ps.every( ( p ) => p && ( p.v === undefined || p.v >= MIN_VIS ) );
const mid = ( a, b ) => vec( a ).add( vec( b ) ).multiplyScalar( 0.5 );

/** Rotation d'un repère (x latéral, y haut) ; null si dégénéré. */
function frameQuat( x, up ) {

	const X = x.clone().normalize();
	const Y = up.clone().addScaledVector( X, - up.dot( X ) );
	if ( Y.lengthSq() < 1e-10 || X.lengthSq() < 1e-10 ) return null;
	Y.normalize();
	const Z = new THREE.Vector3().crossVectors( X, Y );
	return new THREE.Quaternion().setFromRotationMatrix( new THREE.Matrix4().makeBasis( X, Y, Z ) );

}

/** Repère tête : x = oreille gauche − oreille droite, z = vers le nez. */
function headQuat( P ) {

	if ( ! ok( P[ MP.earL ], P[ MP.earR ], P[ MP.nose ] ) ) return null;
	const X = vec( P[ MP.earL ] ).sub( vec( P[ MP.earR ] ) ).normalize();
	const Z = vec( P[ MP.nose ] ).sub( mid( P[ MP.earL ], P[ MP.earR ] ) );
	Z.addScaledVector( X, - Z.dot( X ) );
	if ( Z.lengthSq() < 1e-10 ) return null;
	Z.normalize();
	const Y = new THREE.Vector3().crossVectors( Z, X );
	return new THREE.Quaternion().setFromRotationMatrix( new THREE.Matrix4().makeBasis( X, Y, Z ) );

}

/** Repères bassin / poitrine / tête de la pose courante. */
export function bodyFrames( P ) {

	const out = { hips: null, chest: null, head: headQuat( P ) };
	if ( ok( P[ MP.hipL ], P[ MP.hipR ], P[ MP.shL ], P[ MP.shR ] ) ) {

		const up = mid( P[ MP.shL ], P[ MP.shR ] ).sub( mid( P[ MP.hipL ], P[ MP.hipR ] ) );
		out.hips = frameQuat( vec( P[ MP.hipL ] ).sub( vec( P[ MP.hipR ] ) ), up );
		out.chest = frameQuat( vec( P[ MP.shL ] ).sub( vec( P[ MP.shR ] ) ), up );

	}

	return out;

}

/**
 * Cibles de direction : os → [point de départ, point d'arrivée] (indices MP).
 */
function limbTargets( S, side, P, hand ) {

	const L = side > 0;
	const t = {};
	const pair = ( a, b ) => ( ok( P[ a ], P[ b ] ) ? vec( P[ b ] ).sub( vec( P[ a ] ) ) : null );
	t[ `${ S }Arm` ] = pair( L ? MP.shL : MP.shR, L ? MP.elL : MP.elR );
	t[ `${ S }ForeArm` ] = pair( L ? MP.elL : MP.elR, L ? MP.wrL : MP.wrR );
	t[ `${ S }UpLeg` ] = pair( L ? MP.hipL : MP.hipR, L ? MP.kneeL : MP.kneeR );
	t[ `${ S }Leg` ] = pair( L ? MP.kneeL : MP.kneeR, L ? MP.ankleL : MP.ankleR );
	t[ `${ S }Foot` ] = pair( L ? MP.ankleL : MP.ankleR, L ? MP.footL : MP.footR );

	if ( hand ) {

		// main détaillée : 0 poignet, 5 index, 9 majeur, 13 annulaire, 17 auriculaire
		const H = hand.map( vec );
		t[ `${ S }Hand` ] = H[ 9 ].clone().sub( H[ 0 ] );
		t[ `${ S }Hand:side` ] = H[ 5 ].clone().sub( H[ 17 ] );
		const chains = { Thumb: [ 1, 2, 3, 4 ], Index: [ 5, 6, 7, 8 ], Middle: [ 9, 10, 11, 12 ], Ring: [ 13, 14, 15, 16 ], Pinky: [ 17, 18, 19, 20 ] };
		for ( const [ f, c ] of Object.entries( chains ) ) for ( let i = 0; i < 3; i ++ ) t[ `${ S }Hand${ f }${ i + 1 }` ] = H[ c[ i + 1 ] ].clone().sub( H[ c[ i ] ] );

	} else {

		const w = L ? MP.wrL : MP.wrR, ix = L ? MP.indexL : MP.indexR, pk = L ? MP.pinkyL : MP.pinkyR;
		if ( ok( P[ w ], P[ ix ], P[ pk ] ) ) {

			t[ `${ S }Hand` ] = mid( P[ ix ], P[ pk ] ).sub( vec( P[ w ] ) );
			t[ `${ S }Hand:side` ] = vec( P[ ix ] ).sub( vec( P[ pk ] ) );

		}

	}

	return t;

}

/**
 * Prépare les données de repos dont le solveur a besoin (une fois par rig).
 */
export function prepareSolver( rig ) {

	const dirChild = {};
	for ( const b of rig.bones ) {

		const kids = b.children.filter( ( c ) => c.isBone && ! /Twist$|Eye|Eyelid|Brow|Cheek|Lip|Jaw/.test( c.userData.joint ) );
		const name = b.userData.joint;
		const pref = { Hips: 'Spine', Spine2: 'Neck', LeftHand: 'LeftHandMiddle1', RightHand: 'RightHandMiddle1' }[ name ];
		const child = ( pref && rig.byName[ pref ] ) || ( kids.length === 1 ? kids[ 0 ] : null );
		if ( child ) dirChild[ name ] = child.userData.restWorldP.clone().sub( b.userData.restWorldP ).normalize();

	}

	// côté « pouce » de la main au repos (index − auriculaire)
	const handSide = {};
	for ( const S of [ 'Left', 'Right' ] ) {

		const ix = rig.byName[ `${ S }HandIndex1` ], pk = rig.byName[ `${ S }HandPinky1` ];
		handSide[ S ] = ix && pk ? ix.userData.restWorldP.clone().sub( pk.userData.restWorldP ).normalize() : null;

	}

	return { dirChild, handSide };

}

/**
 * Applique une pose au rig.
 * @param P      33 points {x,y,z,v} (repère perso) ou null
 * @param hands  { Left: 21 pts | null, Right: 21 pts | null }
 * @param calib  { hips: Quaternion, chest, head } : pose neutre à retrancher
 * @param root   { y: hauteur des hanches (m, repère perso), x: décalage latéral } ou null
 */
export function solvePose( rig, solver, P, hands = {}, calib = {}, root = null ) {

	const frames = bodyFrames( P );
	const rel = ( q, c ) => ( q ? ( c ? q.clone().multiply( c.clone().invert() ) : q.clone() ) : null );
	const hipsD = rel( frames.hips, calib.hips );
	const chestD = rel( frames.chest, calib.chest );
	const headD = rel( frames.head, calib.head );

	const targets = {
		...limbTargets( 'Left', 1, P, hands.Left ),
		...limbTargets( 'Right', - 1, P, hands.Right ),
	};

	const world = new Map();
	const rootQ = rig.root.getWorldQuaternion( new THREE.Quaternion() );
	const arc = new THREE.Quaternion();

	for ( const b of rig.bones ) {

		const name = b.userData.joint;
		const parentW = b.parent && b.parent.isBone ? world.get( b.parent ) : rootQ;
		const follow = parentW.clone().multiply( b.userData.restLocalQ );
		let W = follow;

		const spineMix = { Hips: 0, Spine: 0.33, Spine1: 0.66, Spine2: 1 }[ name ];
		if ( spineMix !== undefined && hipsD && chestD ) {

			W = hipsD.clone().slerp( chestD, spineMix ).multiply( b.userData.restWorldQ );

		} else if ( name === 'Neck' && chestD && headD ) {

			W = chestD.clone().slerp( headD, 0.4 ).multiply( b.userData.restWorldQ );

		} else if ( name === 'Head' && headD ) {

			W = headD.clone().multiply( b.userData.restWorldQ );

		} else if ( targets[ name ] && solver.dirChild[ name ] && targets[ name ].lengthSq() > 1e-12 ) {

			// direction : on part de la pose « héritée » du parent
			const delta = follow.clone().multiply( b.userData.restWorldQ.clone().invert() );
			const cur = solver.dirChild[ name ].clone().applyQuaternion( delta );
			arc.setFromUnitVectors( cur, _v.copy( targets[ name ] ).normalize() );
			W = arc.clone().multiply( follow );

			// torsion de la main : aligne le côté index → auriculaire
			const S = name === 'LeftHand' ? 'Left' : name === 'RightHand' ? 'Right' : null;
			const side = S && targets[ `${ name }:side` ];
			if ( S && side && solver.handSide[ S ] ) {

				const axis = _v.copy( targets[ name ] ).normalize().clone();
				const restSide = solver.handSide[ S ].clone().applyQuaternion( W.clone().multiply( b.userData.restWorldQ.clone().invert() ) );
				const a = restSide.addScaledVector( axis, - restSide.dot( axis ) );
				const d = side.clone().addScaledVector( axis, - side.dot( axis ) );
				if ( a.lengthSq() > 1e-10 && d.lengthSq() > 1e-10 ) {

					const tw = new THREE.Quaternion().setFromUnitVectors( a.normalize(), d.normalize() );
					W = tw.multiply( W );

				}

			}

		}

		world.set( b, W );
		b.quaternion.copy( parentW.clone().invert().multiply( W ) );

	}

	const hips = rig.byName.Hips;
	if ( root ) {

		const p = hips.userData.restWorldP.clone();
		if ( root.y !== undefined ) p.y = root.y;
		if ( root.x !== undefined ) p.x += root.x;
		if ( root.z !== undefined ) p.z += root.z;
		hips.position.copy( rig.root.worldToLocal( p ) );

	} else {

		hips.position.copy( hips.userData.restLocalP );

	}

	rig.root.updateMatrixWorld( true );

}
