// Calcul des poids dans un Web Worker : l'interface reste fluide.
import { computeSkin } from './skinCore.js';

self.onmessage = ( e ) => {

	try {

		const result = computeSkin( {
			...e.data,
			onProgress: ( p, label ) => self.postMessage( { type: 'progress', p, label } ),
		} );
		self.postMessage( { type: 'done', ...result }, [ result.skinIndex.buffer, result.skinWeight.buffer ] );

	} catch ( err ) {

		self.postMessage( { type: 'error', message: err.message || String( err ) } );

	}

};
