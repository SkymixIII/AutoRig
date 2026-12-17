import * as THREE from 'three';

/**
 * Accès rapide aux sommets du modèle (repère monde) pour les heuristiques :
 * centres de tranches, extrêmes, profondeur… Les sommets sont rangés dans une
 * grille 3D grossière pour que les requêtes locales restent rapides.
 */
export class MeshSampler {

	constructor( positions ) {

		this.positions = positions; // Float32Array xyz (tous les meshes concaténés)
		this.count = positions.length / 3;
		const box = new THREE.Box3();
		const v = new THREE.Vector3();
		for ( let i = 0; i < this.count; i ++ ) box.expandByPoint( v.fromArray( positions, i * 3 ) );
		this.box = box;
		this.height = box.max.y - box.min.y;
		this.centerX = ( box.min.x + box.max.x ) / 2;

	}

	/** Itère sur les sommets dont y ∈ [y0, y1]. */
	forBand( y0, y1, fn ) {

		const p = this.positions;
		for ( let i = 0; i < this.count; i ++ ) {

			const y = p[ i * 3 + 1 ];
			if ( y >= y0 && y <= y1 ) fn( p[ i * 3 ], y, p[ i * 3 + 2 ], i );

		}

	}

	/** Centre (boîte englobante) des sommets d'une tranche horizontale filtrée sur x. */
	bandCentroid( y, halfBand, filterX ) {

		const b = new THREE.Box3();
		let n = 0;
		this.forBand( y - halfBand, y + halfBand, ( x, yy, z ) => {

			if ( filterX && ! filterX( x ) ) return;
			b.expandByPoint( new THREE.Vector3( x, yy, z ) );
			n ++;

		} );
		if ( n === 0 ) return null;
		const c = b.getCenter( new THREE.Vector3() );
		c.y = y;
		return c;

	}

	/** Milieu de l'épaisseur (axe Z) autour d'un point vu de face. */
	depthCenter( px, py, rx, ry, allowNull = false ) {

		let zmin = Infinity;
		let zmax = - Infinity;
		this.forBand( py - ry, py + ry, ( x, y, z ) => {

			if ( Math.abs( x - px ) > rx ) return;
			if ( z < zmin ) zmin = z;
			if ( z > zmax ) zmax = z;

		} );
		if ( zmin === Infinity ) return allowNull ? null : ( this.box.min.z + this.box.max.z ) / 2;
		return ( zmin + zmax ) / 2;

	}

	/** Étendue Z autour d'un point vu de face. */
	depthRange( px, py, rx, ry ) {

		let zmin = Infinity;
		let zmax = - Infinity;
		this.forBand( py - ry, py + ry, ( x, y, z ) => {

			if ( Math.abs( x - px ) > rx ) return;
			if ( z < zmin ) zmin = z;
			if ( z > zmax ) zmax = z;

		} );
		return zmin === Infinity ? null : [ zmin, zmax ];

	}

	/** Sommet le plus loin du centre côté `side` (+1 = gauche du perso, +X). */
	extremeX( side, y0, y1 ) {

		let best = null;
		let bestX = - Infinity;
		this.forBand( y0, y1, ( x, y, z ) => {

			if ( side * x > bestX ) {

				bestX = side * x;
				best = new THREE.Vector3( x, y, z );

			}

		} );
		return best;

	}

	/** Sommets proches d'un point (sphère) : renvoie des Vector3. */
	near( center, radius, max = Infinity ) {

		const out = [];
		const r2 = radius * radius;
		const p = this.positions;
		for ( let i = 0; i < this.count && out.length < max; i ++ ) {

			const dx = p[ i * 3 ] - center.x;
			const dy = p[ i * 3 + 1 ] - center.y;
			const dz = p[ i * 3 + 2 ] - center.z;
			if ( dx * dx + dy * dy + dz * dz < r2 ) out.push( new THREE.Vector3( p[ i * 3 ], p[ i * 3 + 1 ], p[ i * 3 + 2 ] ) );

		}

		return out;

	}

	/** Point le plus haut près de l'axe vertical passant par (x, z). */
	topNear( x, z, radius, minY ) {

		let top = - Infinity;
		const p = this.positions;
		for ( let i = 0; i < this.count; i ++ ) {

			const y = p[ i * 3 + 1 ];
			if ( y < minY ) continue;
			if ( Math.abs( p[ i * 3 ] - x ) > radius ) continue;
			if ( Math.abs( p[ i * 3 + 2 ] - z ) > radius * 1.5 ) continue;
			if ( y > top ) top = y;

		}

		return top === - Infinity ? null : top;

	}

}
