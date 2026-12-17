// Copie les dépendances lourdes dans public/vendor pour que l'appli fonctionne
// hors-ligne, sans CDN :
//  - assimp (WebAssembly) pour les formats rares ;
//  - MediaPipe Pose (WebAssembly + modèle) pour la capture de mouvement.
// (Les décodeurs Draco / Basis sont gérés par three + Vite.)
import { cpSync, mkdirSync, existsSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join( dirname( fileURLToPath( import.meta.url ) ), '..' );
const nm = join( root, 'node_modules' );
const out = join( root, 'public', 'vendor' );

const copies = [
	[ 'assimpjs/dist', 'assimp' ],
	[ '@mediapipe/tasks-vision/wasm', 'mediapipe/wasm' ],
];

for ( const [ from, to ] of copies ) {

	const src = join( nm, from );
	if ( ! existsSync( src ) ) {

		console.warn( `[copy-vendor] introuvable : ${ src } (lance "npm install")` );
		continue;

	}

	mkdirSync( join( out, to ), { recursive: true } );
	cpSync( src, join( out, to ), { recursive: true } );

}

// Modèle de détection du corps (Apache 2.0), téléchargé une seule fois
const MODELS = {
	'pose_landmarker_full.task': 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/latest/pose_landmarker_full.task',
	'hand_landmarker.task': 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/latest/hand_landmarker.task',
};
for ( const [ name, url ] of Object.entries( MODELS ) ) {

	const file = join( out, 'mediapipe', name );
	if ( existsSync( file ) ) continue;
	try {

		const res = await fetch( url );
		if ( ! res.ok ) throw new Error( `HTTP ${ res.status }` );
		mkdirSync( dirname( file ), { recursive: true } );
		writeFileSync( file, new Uint8Array( await res.arrayBuffer() ) );
		console.log( `[copy-vendor] modèle téléchargé : ${ name }` );

	} catch ( e ) {

		console.warn( `[copy-vendor] impossible de télécharger ${ name } (${ e.message }) : la capture de mouvement sera indisponible.` );

	}

}

console.log( '[copy-vendor] assimp + MediaPipe copiés dans public/vendor' );
