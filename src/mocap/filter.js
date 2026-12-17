/**
 * Filtre « One Euro » (Casiez et al.) : lisse fortement quand le mouvement est
 * lent (supprime le tremblement), peu quand il est rapide (pas de retard).
 */
export class OneEuro {

	constructor( { minCutoff = 1.2, beta = 0.02, dCutoff = 1 } = {} ) {

		this.minCutoff = minCutoff;
		this.beta = beta;
		this.dCutoff = dCutoff;
		this.x = null;
		this.dx = 0;
		this.t = 0;

	}

	reset() {

		this.x = null;

	}

	filter( value, t ) {

		if ( this.x === null ) {

			this.x = value;
			this.dx = 0;
			this.t = t;
			return value;

		}

		const dt = Math.max( 1e-3, t - this.t );
		this.t = t;
		const alpha = ( cutoff ) => 1 / ( 1 + 1 / ( 2 * Math.PI * cutoff * dt ) );
		const dx = ( value - this.x ) / dt;
		this.dx += alpha( this.dCutoff ) * ( dx - this.dx );
		const cutoff = this.minCutoff + this.beta * Math.abs( this.dx );
		this.x += alpha( cutoff ) * ( value - this.x );
		return this.x;

	}

}

/** Banque de filtres pour N points 3D. */
export class PointFilter {

	constructor( count, opts ) {

		this.filters = Array.from( { length: count * 3 }, () => new OneEuro( opts ) );

	}

	reset() {

		this.filters.forEach( ( f ) => f.reset() );

	}

	apply( points, t ) {

		return points.map( ( p, i ) => p && {
			x: this.filters[ i * 3 ].filter( p.x, t ),
			y: this.filters[ i * 3 + 1 ].filter( p.y, t ),
			z: this.filters[ i * 3 + 2 ].filter( p.z, t ),
			v: p.v,
		} );

	}

}
