import * as THREE from 'three';

/**
 * Repères que l'utilisateur place sur le mesh (même principe que Mixamo).
 *
 * Conventions : Y vers le haut, le personnage regarde vers +Z (vers la caméra
 * de face). La GAUCHE du personnage est donc en +X (à DROITE de l'écran).
 *
 *  - depth: 'center' → le point est placé au milieu de l'épaisseur du mesh
 *    (entrée et sortie du rayon), là où doit se trouver l'articulation ;
 *  - depth: 'surface' → le point reste à la surface (yeux, bouche).
 *  - mirror → nom du repère symétrique (placement en miroir).
 */
export const LANDMARKS = [
	{ id: 'chin', label: 'Menton', color: 0xf5c542, depth: 'center' },
	{ id: 'wristL', label: 'Poignet gauche', hint: 'à droite de l\'écran', color: 0x5b9dff, depth: 'center', mirror: 'wristR' },
	{ id: 'wristR', label: 'Poignet droit', hint: 'à gauche de l\'écran', color: 0x5b9dff, depth: 'center', mirror: 'wristL' },
	{ id: 'elbowL', label: 'Coude gauche', color: 0x46c28e, depth: 'center', mirror: 'elbowR' },
	{ id: 'elbowR', label: 'Coude droit', color: 0x46c28e, depth: 'center', mirror: 'elbowL' },
	{ id: 'kneeL', label: 'Genou gauche', color: 0xef6a6a, depth: 'center', mirror: 'kneeR' },
	{ id: 'kneeR', label: 'Genou droit', color: 0xef6a6a, depth: 'center', mirror: 'kneeL' },
	{ id: 'groin', label: 'Aine (entrejambe)', color: 0xc77dff, depth: 'center' },
	// visage (seulement si le rig du visage est demandé)
	{ id: 'eyeL', label: 'Œil gauche (pupille)', color: 0x7ee8fa, depth: 'surface', mirror: 'eyeR', face: true },
	{ id: 'eyeR', label: 'Œil droit (pupille)', color: 0x7ee8fa, depth: 'surface', mirror: 'eyeL', face: true },
	{ id: 'mouth', label: 'Bouche (milieu des lèvres)', color: 0xff9f6b, depth: 'surface', face: true },
];

export const landmarkById = Object.fromEntries( LANDMARKS.map( ( l ) => [ l.id, l ] ) );

export function activeLandmarks( withFace ) {

	return LANDMARKS.filter( ( l ) => withFace || ! l.face );

}

/**
 * Point placé à partir d'un rayon de picking : pour 'center', milieu entre
 * l'entrée dans le mesh et la sortie de la même partie du corps.
 */
export function pointFromHits( hits, ray, depth ) {

	if ( ! hits.length ) return null;
	const first = hits[ 0 ];
	if ( depth === 'surface' ) return first.point.clone();

	// sortie de la partie du corps : première face orientée dans le sens du rayon
	const n = new THREE.Vector3();
	for ( let i = 1; i < hits.length; i ++ ) {

		const h = hits[ i ];
		if ( h.distance - first.distance < 1e-6 || ! h.face ) continue;
		n.copy( h.face.normal ).transformDirection( h.object.matrixWorld );
		if ( n.dot( ray.direction ) > 0 ) return first.point.clone().lerp( h.point, 0.5 );

	}

	// normales peu fiables (mesh retourné, non fermé…) : on prend la face suivante
	if ( hits.length > 1 ) return first.point.clone().lerp( hits[ 1 ].point, 0.5 );
	return null;

}

/** Symétrique d'un point par rapport au plan x = centerX. */
export function mirrorPoint( p, centerX ) {

	return new THREE.Vector3( 2 * centerX - p.x, p.y, p.z );

}

/**
 * Placement automatique de départ (personnage en T-pose ou A-pose, de face).
 * L'utilisateur n'a plus qu'à corriger.
 */
export function guessLandmarks( sampler ) {

	const { min, max } = sampler.box;
	const h = max.y - min.y;
	const cx = sampler.centerX;
	const y = ( f ) => min.y + f * h;
	const out = {};

	const depthAt = ( px, py, rx, ry ) => sampler.depthCenter( px, py, rx, ry );

	out.chin = new THREE.Vector3( cx, y( 0.865 ), 0 );
	out.chin.z = depthAt( cx, out.chin.y, 0.03 * h, 0.02 * h );
	out.groin = new THREE.Vector3( cx, y( 0.47 ), 0 );
	out.groin.z = depthAt( cx, out.groin.y, 0.04 * h, 0.02 * h );

	// genoux : centre des sommets de chaque jambe vers 27 % de la hauteur
	for ( const side of [ 1, - 1 ] ) {

		const k = sampler.bandCentroid( y( 0.27 ), 0.015 * h, ( x ) => side * ( x - cx ) > 0.005 * h );
		const key = side > 0 ? 'kneeL' : 'kneeR';
		out[ key ] = k || new THREE.Vector3( cx + side * 0.06 * h, y( 0.27 ), 0 );

	}

	// bras : sommet le plus éloigné latéralement au-dessus de la taille = bout des doigts
	for ( const side of [ 1, - 1 ] ) {

		const tip = sampler.extremeX( side, y( 0.45 ), y( 0.95 ) );
		const shoulder = new THREE.Vector3( cx + side * 0.11 * h, y( 0.81 ), out.chin.z );
		let wrist;
		let elbow;
		if ( tip && Math.abs( tip.x - cx ) > 0.2 * h ) {

			const dir = tip.clone().sub( shoulder );
			const len = dir.length();
			dir.normalize();
			wrist = shoulder.clone().addScaledVector( dir, len - 0.105 * h );
			elbow = shoulder.clone().addScaledVector( dir, ( len - 0.105 * h ) * 0.5 );

		} else {

			// bras le long du corps
			wrist = new THREE.Vector3( cx + side * 0.2 * h, y( 0.5 ), out.chin.z );
			elbow = new THREE.Vector3( cx + side * 0.17 * h, y( 0.63 ), out.chin.z );

		}

		for ( const p of [ wrist, elbow ] ) p.z = depthAt( p.x, p.y, 0.02 * h, 0.02 * h, true ) ?? p.z;
		out[ side > 0 ? 'wristL' : 'wristR' ] = wrist;
		out[ side > 0 ? 'elbowL' : 'elbowR' ] = elbow;

	}

	// visage : proportions moyennes d'une tête, sur la surface avant
	const top = sampler.topNear( cx, out.chin.z, 0.06 * h, out.chin.y ) ?? out.chin.y + 0.13 * h;
	const headH = Math.max( top - out.chin.y, 0.05 * h );
	const front = ( x, yy ) => {

		const r = sampler.depthRange( x, yy, 0.01 * h, 0.01 * h );
		return r ? r[ 1 ] : out.chin.z;

	};

	const eyeY = out.chin.y + 0.5 * headH;
	for ( const side of [ 1, - 1 ] ) {

		const x = cx + side * 0.135 * headH;
		out[ side > 0 ? 'eyeL' : 'eyeR' ] = new THREE.Vector3( x, eyeY, front( x, eyeY ) );

	}

	const mouthY = out.chin.y + 0.2 * headH;
	out.mouth = new THREE.Vector3( cx, mouthY, front( cx, mouthY ) );

	return out;

}
