// Copie assimp (WebAssembly) dans public/vendor pour que l'appli fonctionne
// hors-ligne, sans CDN. (Les décodeurs Draco / Basis sont gérés par three + Vite.)
import { cpSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join( dirname( fileURLToPath( import.meta.url ) ), '..' );
const nm = join( root, 'node_modules' );
const out = join( root, 'public', 'vendor' );

const copies = [
	[ 'assimpjs/dist', 'assimp' ],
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

console.log( '[copy-vendor] assimp copié dans public/vendor' );
