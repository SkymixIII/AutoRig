import * as THREE from 'three';

/**
 * Génération du squelette à partir des repères.
 *
 * Niveaux de détail :
 *  - light    : 25 os (Mixamo « sans doigts ») ;
 *  - standard : 65 os, la hiérarchie et les noms exacts du squelette Mixamo ;
 *  - detailed : standard + 8 os de twist (bras, avant-bras, cuisses, tibias).
 * Visage :
 *  - none ;
 *  - bones : mâchoire, yeux, paupières, sourcils, lèvres, joues (15 os) ;
 *  - blendshapes : yeux en os (2) + shape keys ARKit générées sur le mesh.
 *
 * Tous les os sont nommés « mixamorig:<Nom> » à l'export, comme Mixamo.
 */

export const LEVELS = {
	light: { label: 'Léger', fingers: false, twist: false },
	standard: { label: 'Standard Mixamo', fingers: true, twist: false },
	detailed: { label: 'Détaillé', fingers: true, twist: true },
};

export const PREFIX = 'mixamorig:';
const FINGERS = [ 'Thumb', 'Index', 'Middle', 'Ring', 'Pinky' ];

const V = ( x = 0, y = 0, z = 0 ) => new THREE.Vector3( x, y, z );

/**
 * @param {Record<string, THREE.Vector3>} lm repères
 * @param {import('./sampler.js').MeshSampler} sampler
 * @returns {{ joints: Joint[], info: object }}
 *
 * Joint = { name, parent, pos, tail (fin du segment de skinning), deform, side }
 */
export function buildSkeleton( lm, sampler, { level = 'standard', face = 'none' } = {} ) {

	const opts = LEVELS[ level ] || LEVELS.standard;
	const joints = [];
	const byName = {};
	const add = ( name, parent, pos, extra = {} ) => {

		const j = { name, parent, pos: pos.clone(), tail: null, deform: true, ...extra };
		joints.push( j );
		byName[ name ] = j;
		return j;

	};

	const floor = sampler.box.min.y;
	const C = lm.chin;
	const G = lm.groin;
	const H = Math.max( C.y - G.y, sampler.height * 0.2 ); // longueur du torse (aine → menton)
	const midX = ( C.x + G.x ) / 2;
	const depth = ( x, y, rx = 0.12 * H, ry = 0.03 * H ) => sampler.depthCenter( x, y, rx, ry );

	// --- Colonne -------------------------------------------------------------
	const hips = add( 'Hips', null, V( G.x, G.y + 0.1 * H, G.z ) );
	const neckBase = V( C.x, C.y - 0.17 * H, 0 );
	neckBase.z = depth( neckBase.x, neckBase.y, 0.08 * H );
	const spinePos = ( t ) => {

		const p = hips.pos.clone().lerp( neckBase, t );
		p.z = depth( p.x, p.y, 0.1 * H );
		return p;

	};

	const spine = add( 'Spine', 'Hips', spinePos( 0.22 ) );
	const spine1 = add( 'Spine1', 'Spine', spinePos( 0.47 ) );
	const spine2 = add( 'Spine2', 'Spine1', spinePos( 0.72 ) );
	const neck = add( 'Neck', 'Spine2', neckBase );
	const headPos = V( C.x, C.y + 0.04 * H, 0 );
	headPos.z = depth( headPos.x, headPos.y, 0.06 * H );
	const head = add( 'Head', 'Neck', headPos );
	const top = sampler.topNear( C.x, head.pos.z, 0.15 * H, C.y ) ?? ( C.y + 0.35 * H );
	add( 'HeadTop_End', 'Head', V( C.x, top, head.pos.z ), { deform: false } );
	void spine; void spine1; void spine2; void neck;

	// --- Jambes ----------------------------------------------------------------
	for ( const side of [ 1, - 1 ] ) {

		const S = side > 0 ? 'Left' : 'Right';
		const knee = side > 0 ? lm.kneeL : lm.kneeR;
		const offset = THREE.MathUtils.clamp( Math.abs( knee.x - G.x ) * 0.9, 0.12 * H, 0.3 * H );
		const upLeg = add( `${ S }UpLeg`, 'Hips', V( G.x + side * offset, G.y + 0.04 * H, ( G.z + hips.pos.z ) / 2 ), { side } );
		add( `${ S }Leg`, `${ S }UpLeg`, knee, { side } );

		// cheville : centre de la tranche de la jambe vers 17 % de la hauteur du genou
		const ankleY = floor + ( knee.y - floor ) * 0.17;
		const legDir = knee.clone().sub( upLeg.pos ).normalize();
		const guessX = knee.x + legDir.x / Math.max( Math.abs( legDir.y ), 0.3 ) * - ( knee.y - ankleY );
		let ankle = sampler.bandCentroid( ankleY, 0.012 * H, ( x ) => side * ( x - G.x ) > 0.02 * H && Math.abs( x - guessX ) < 0.25 * H );
		if ( ! ankle ) ankle = V( guessX, ankleY, knee.z );
		// la cheville est plus en arrière que le centre de la tranche (le pied part vers l'avant)
		const range = sampler.depthRange( ankle.x, ankleY, 0.06 * H, 0.012 * H );
		if ( range ) ankle.z = range[ 0 ] + Math.min( range[ 1 ] - range[ 0 ], 0.25 * H ) * 0.45;
		add( `${ S }Foot`, `${ S }Leg`, ankle, { side } );

		// pied : bout du pied = sommet le plus en avant sous la cheville
		let tipZ = - Infinity;
		let footX = 0;
		let footN = 0;
		sampler.forBand( floor, ankleY, ( x, y, z ) => {

			if ( Math.abs( x - ankle.x ) > 0.15 * H ) return;
			if ( z > tipZ ) tipZ = z;
			footX += x;
			footN ++;

		} );
		if ( tipZ === - Infinity ) tipZ = ankle.z + 0.3 * H;
		footX = footN ? footX / footN : ankle.x;
		const toeY = floor + ( ankleY - floor ) * 0.35;
		add( `${ S }ToeBase`, `${ S }Foot`, V( footX, toeY, ankle.z + ( tipZ - ankle.z ) * 0.68 ), { side } );
		add( `${ S }Toe_End`, `${ S }ToeBase`, V( footX, toeY, tipZ ), { side, deform: false } );

	}

	// --- Bras -------------------------------------------------------------------
	for ( const side of [ 1, - 1 ] ) {

		const S = side > 0 ? 'Left' : 'Right';
		const wrist = side > 0 ? lm.wristL : lm.wristR;
		const elbow = side > 0 ? lm.elbowL : lm.elbowR;
		const fore = wrist.clone().sub( elbow );
		const foreLen = fore.length();
		const foreDir = fore.clone().normalize();

		// articulation de l'épaule : prolongement de l'avant-bras (bras tendu au repos),
		// bornée par l'anatomie
		const arm = elbow.clone().addScaledVector( foreDir, - foreLen * 1.08 );
		const minOff = 0.17 * H;
		const maxOff = 0.42 * H;
		const off = THREE.MathUtils.clamp( side * ( arm.x - C.x ), minOff, maxOff );
		arm.x = C.x + side * off;
		arm.y = THREE.MathUtils.clamp( arm.y, neckBase.y - 0.22 * H, neckBase.y + 0.02 * H );
		arm.z = THREE.MathUtils.lerp( neckBase.z, elbow.z, 0.35 );

		const clav = V( C.x + side * 0.07 * H, arm.y + 0.06 * H, neckBase.z + 0.02 * H );
		clav.y = Math.min( clav.y, neckBase.y );
		add( `${ S }Shoulder`, 'Spine2', clav, { side } );
		add( `${ S }Arm`, `${ S }Shoulder`, arm, { side } );
		add( `${ S }ForeArm`, `${ S }Arm`, elbow, { side } );
		const hand = add( `${ S }Hand`, `${ S }ForeArm`, wrist, { side } );

		const h = analyseHand( wrist, elbow, sampler, H, side );
		if ( opts.fingers ) {

			for ( const f of FINGERS ) {

				const chain = h.fingers[ f ];
				let parent = `${ S }Hand`;
				chain.forEach( ( p, i ) => {

					const name = `${ S }Hand${ f }${ i + 1 }`;
					add( name, parent, p, { side, deform: i < 3 } );
					parent = name;

				} );

			}

			hand.tail = h.fingers.Middle[ 0 ].clone();

		} else {

			hand.tail = wrist.clone().addScaledVector( foreDir, h.length * 0.75 );

		}

	}

	// --- Twist (niveau détaillé) -------------------------------------------------
	if ( opts.twist ) {

		for ( const side of [ 1, - 1 ] ) {

			const S = side > 0 ? 'Left' : 'Right';
			const twist = ( bone, child, t ) => {

				const a = byName[ bone ];
				const b = byName[ child ];
				const p = a.pos.clone().lerp( b.pos, t );
				const j = add( `${ bone }Twist`, bone, p, { side, twist: true } );
				j.tail = b.pos.clone();
				a.tail = p.clone();

			};

			twist( `${ S }Arm`, `${ S }ForeArm`, 0.5 );
			twist( `${ S }ForeArm`, `${ S }Hand`, 0.55 );
			twist( `${ S }UpLeg`, `${ S }Leg`, 0.5 );
			twist( `${ S }Leg`, `${ S }Foot`, 0.55 );

		}

	}

	// --- Visage -------------------------------------------------------------------
	let faceFrame = null;
	if ( face !== 'none' && lm.eyeL && lm.eyeR && lm.mouth ) {

		faceFrame = makeFaceFrame( lm, head.pos );
		const F = faceFrame;
		for ( const side of [ 1, - 1 ] ) {

			const S = side > 0 ? 'Left' : 'Right';
			const eye = side > 0 ? F.eyeL : F.eyeR;
			add( `${ S }Eye`, 'Head', eye.clone().add( V( 0, 0, - F.eyeRadius ) ), { side, face: true, tailDir: V( 0, 0, 1 ) } );

		}

		if ( face === 'bones' ) {

			add( 'Jaw', 'Head', F.jawPivot, { face: true, tailPos: F.chinTip } );
			for ( const side of [ 1, - 1 ] ) {

				const S = side > 0 ? 'Left' : 'Right';
				const eye = side > 0 ? F.eyeL : F.eyeR;
				const ec = eye.clone().add( V( 0, 0, - F.eyeRadius ) );
				add( `${ S }EyelidUpper`, 'Head', ec, { side, face: true, region: `lidUp${ S }`, tailPos: eye.clone().add( V( 0, F.s * 0.12, 0 ) ) } );
				add( `${ S }EyelidLower`, 'Head', ec, { side, face: true, region: `lidLow${ S }`, tailPos: eye.clone().add( V( 0, - F.s * 0.12, 0 ) ) } );
				add( `${ S }Brow`, 'Head', F.brow( side ), { side, face: true, region: `brow${ S }`, tailDir: V( 0, 0, 1 ) } );
				add( `${ S }Cheek`, 'Head', F.cheek( side ), { side, face: true, region: `cheek${ S }`, tailDir: V( 0, 0, 1 ) } );
				add( `${ S }LipCorner`, 'Head', F.corner( side ), { side, face: true, region: `corner${ S }`, tailDir: V( 0, 0, 1 ) } );

			}

			add( 'UpperLip', 'Head', F.mouth.clone().add( V( 0, F.s * 0.08, 0 ) ), { face: true, region: 'lipUp', tailDir: V( 0, 0, 1 ) } );
			add( 'LowerLip', 'Jaw', F.mouth.clone().add( V( 0, - F.s * 0.1, 0 ) ), { face: true, region: 'lipLow', tailDir: V( 0, 0, 1 ) } );

		}

	}

	// --- Segments de skinning (tête → enfant principal) ---------------------------
	const PRIMARY = { Hips: 'Spine', Spine2: 'Neck', Head: 'HeadTop_End' };
	for ( const j of joints ) {

		if ( j.tail ) continue;
		if ( j.tailPos ) {

			j.tail = j.tailPos.clone();
			continue;

		}

		const kids = joints.filter( ( k ) => k.parent === j.name && ! k.face && ! k.twist );
		const pref = PRIMARY[ j.name ] && byName[ PRIMARY[ j.name ] ];
		const child = pref || ( kids.length === 1 ? kids[ 0 ] : null );
		if ( child ) j.tail = child.pos.clone();
		else if ( j.tailDir ) j.tail = j.pos.clone().addScaledVector( j.tailDir, H * 0.04 );
		else if ( j.parent ) j.tail = j.pos.clone().add( j.pos.clone().sub( byName[ j.parent ].pos ).multiplyScalar( 0.5 ) );
		else j.tail = j.pos.clone().add( V( 0, H * 0.1, 0 ) );

	}

	return { joints, faceFrame, H };

}

/** Repère du visage : tout est exprimé en fonction de l'écart entre les yeux. */
export function makeFaceFrame( lm, headPos ) {

	const eyeL = lm.eyeL.clone();
	const eyeR = lm.eyeR.clone();
	const mouth = lm.mouth.clone();
	const s = Math.max( eyeL.distanceTo( eyeR ), 1e-4 );
	const center = eyeL.clone().add( eyeR ).multiplyScalar( 0.5 );
	const eyeRadius = s * 0.19;
	const jawPivot = V( center.x, center.y - 0.55 * s, Math.min( center.z - 1.35 * s, headPos.z ) );
	const chinTip = V( mouth.x, mouth.y - 0.75 * s, mouth.z - 0.05 * s );
	const side = ( sd ) => ( sd > 0 ? eyeL : eyeR );
	return {
		s, center, eyeL, eyeR, mouth, eyeRadius, jawPivot, chinTip, headPos: headPos.clone(),
		brow: ( sd ) => side( sd ).clone().add( V( 0, 0.42 * s, 0.02 * s ) ),
		cheek: ( sd ) => side( sd ).clone().add( V( sd * 0.08 * s, - 0.55 * s, - 0.08 * s ) ),
		corner: ( sd ) => mouth.clone().add( V( sd * 0.4 * s, 0, - 0.12 * s ) ),
	};

}

/**
 * Analyse de la main : longueur, axe de la largeur (paume), position des doigts.
 * Le pouce est du côté avant (+Z) en T-pose / A-pose classique.
 */
function analyseHand( wrist, elbow, sampler, H, side ) {

	const dir = wrist.clone().sub( elbow ).normalize();
	const pts = sampler.near( wrist.clone().addScaledVector( dir, 0.18 * H ), 0.36 * H );
	const rel = [];
	const tmp = V();
	// rayon du poignet pour filtrer ce qui n'est pas la main (cuisse en A-pose…)
	let rw = 0;
	let nw = 0;
	for ( const p of pts ) {

		tmp.copy( p ).sub( wrist );
		const a = tmp.dot( dir );
		if ( a < 0 || a > 0.03 * H ) continue;
		rw += tmp.addScaledVector( dir, - a ).length();
		nw ++;

	}

	rw = nw ? rw / nw : 0.04 * H;
	const maxRadial = Math.max( rw * 4, 0.08 * H );
	for ( const p of pts ) {

		tmp.copy( p ).sub( wrist );
		const a = tmp.dot( dir );
		if ( a < 0 || a > 0.62 * H ) continue;
		const radial = tmp.clone().addScaledVector( dir, - a );
		if ( radial.length() > maxRadial ) continue;
		rel.push( { a, r: radial } );

	}

	let length = 0.42 * H;
	if ( rel.length > 20 ) {

		const as = rel.map( ( e ) => e.a ).sort( ( x, y ) => x - y );
		length = Math.max( as[ Math.floor( as.length * 0.985 ) ], 0.15 * H );

	}

	// axe de la largeur : plus grande variance dans le plan ⟂ dir (paume + doigts)
	const plane = rel.filter( ( e ) => e.a > length * 0.25 && e.a < length * 0.6 );
	let W = new THREE.Vector3( 0, 0, 1 ).addScaledVector( dir, - dir.z ).normalize();
	if ( plane.length > 10 ) {

		let xx = 0, xy = 0, xz = 0, yy = 0, yz = 0, zz = 0;
		const mean = V();
		plane.forEach( ( e ) => mean.add( e.r ) );
		mean.divideScalar( plane.length );
		for ( const e of plane ) {

			const x = e.r.x - mean.x, y = e.r.y - mean.y, z = e.r.z - mean.z;
			xx += x * x; xy += x * y; xz += x * z; yy += y * y; yz += y * z; zz += z * z;

		}

		// itération de la puissance sur la matrice de covariance
		const m = [ [ xx, xy, xz ], [ xy, yy, yz ], [ xz, yz, zz ] ];
		const w = W.clone();
		for ( let k = 0; k < 40; k ++ ) {

			const nx = m[ 0 ][ 0 ] * w.x + m[ 0 ][ 1 ] * w.y + m[ 0 ][ 2 ] * w.z;
			const ny = m[ 1 ][ 0 ] * w.x + m[ 1 ][ 1 ] * w.y + m[ 1 ][ 2 ] * w.z;
			const nz = m[ 2 ][ 0 ] * w.x + m[ 2 ][ 1 ] * w.y + m[ 2 ][ 2 ] * w.z;
			w.set( nx, ny, nz ).addScaledVector( dir, - w.dot( dir ) );
			if ( w.lengthSq() < 1e-20 ) break;
			w.normalize();

		}

		if ( w.lengthSq() > 0.5 ) W = w;

	}

	if ( W.z < 0 ) W.negate(); // pouce vers l'avant
	const T = dir.clone().cross( W ).normalize(); // épaisseur de la main

	// étendue de la largeur au niveau des métacarpes (hors pouce)
	let wmin = Infinity;
	let wmax = - Infinity;
	let tsum = 0;
	let tn = 0;
	for ( const e of rel ) {

		if ( e.a < length * 0.45 || e.a > length * 0.62 ) continue;
		const w = e.r.dot( W );
		wmin = Math.min( wmin, w );
		wmax = Math.max( wmax, w );
		tsum += e.r.dot( T );
		tn ++;

	}

	if ( wmin === Infinity || wmax - wmin < 0.02 * H ) {

		wmin = - 0.09 * H;
		wmax = 0.09 * H;

	}

	const tc = tn ? tsum / tn : 0;
	const width = wmax - wmin;
	const at = ( a, w, t = tc ) => wrist.clone().addScaledVector( dir, a ).addScaledVector( W, w ).addScaledVector( T, t );

	const fingers = {};
	// Index (côté pouce, +W) → Auriculaire (−W)
	const four = [ 'Index', 'Middle', 'Ring', 'Pinky' ];
	four.forEach( ( name, i ) => {

		const wc = wmax - ( i + 0.5 ) * width / 4;
		let tip = 0;
		for ( const e of rel ) {

			if ( Math.abs( e.r.dot( W ) - wc ) > width / 8 ) continue;
			tip = Math.max( tip, e.a );

		}

		if ( tip < length * 0.6 ) tip = length * ( name === 'Pinky' ? 0.85 : 0.97 );
		const mcp = length * ( name === 'Pinky' ? 0.46 : 0.5 ) * ( tip / length );
		const flen = tip - mcp;
		fingers[ name ] = [ 0, 0.45, 0.75, 1 ].map( ( f ) => at( mcp + flen * f, wc ) );

	} );

	// Pouce : point de la main le plus loin vers l'avant de la largeur et du bout
	let thumbTip = null;
	let best = - Infinity;
	const wIndex = wmax - width / 8;
	for ( const e of rel ) {

		const w = e.r.dot( W );
		if ( w < wIndex || e.a > length * 0.85 ) continue;
		const score = e.a * 0.6 + w;
		if ( score > best ) {

			best = score;
			thumbTip = at( e.a, w, e.r.dot( T ) );

		}

	}

	const thumbBase = at( length * 0.1, wmax * 0.45, tc );
	if ( ! thumbTip || thumbTip.distanceTo( thumbBase ) < 0.08 * H ) thumbTip = at( length * 0.55, wmax + 0.12 * length, tc );
	fingers.Thumb = [ 0, 0.38, 0.7, 1 ].map( ( f ) => thumbBase.clone().lerp( thumbTip, f ) );
	void side;

	return { length, fingers, W, T, dir };

}

/** Compte des os pour l'interface. */
export function boneCount( level, face ) {

	let n = level === 'light' ? 25 : 65;
	if ( level === 'detailed' ) n += 8;
	if ( face === 'bones' ) n += 15;
	if ( face === 'blendshapes' ) n += 2;
	return n;

}
