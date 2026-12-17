// Construit un exécutable autonome (Windows .exe / macOS / Linux) qui embarque
// l'appli : Node « Single Executable Application » + postject.
// Usage : npm run build && node scripts/build-exe.mjs
import { readdirSync, statSync, writeFileSync, copyFileSync, mkdirSync, chmodSync } from 'node:fs';
import { join, relative, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const root = join( dirname( fileURLToPath( import.meta.url ) ), '..' );
const dist = join( root, 'dist' );
const out = join( root, 'release' );
mkdirSync( out, { recursive: true } );

const assets = {};
const walk = ( dir ) => {

	for ( const name of readdirSync( dir ) ) {

		const full = join( dir, name );
		if ( statSync( full ).isDirectory() ) walk( full );
		else assets[ relative( dist, full ).split( '\\' ).join( '/' ) ] = full;

	}

};

walk( dist );

const blob = join( out, 'sea-prep.blob' );
writeFileSync( join( out, 'sea-config.json' ), JSON.stringify( {
	main: join( root, 'desktop', 'main.cjs' ),
	output: blob,
	disableExperimentalSEAWarning: true,
	assets,
}, null, 2 ) );

const run = ( cmd, args ) => execFileSync( cmd, args, { stdio: 'inherit', shell: process.platform === 'win32' } );

run( process.execPath, [ '--experimental-sea-config', join( out, 'sea-config.json' ) ] );

const isWin = process.platform === 'win32';
const isMac = process.platform === 'darwin';
const exe = join( out, isWin ? 'autorig.exe' : 'autorig' );
copyFileSync( process.execPath, exe );
if ( ! isWin ) chmodSync( exe, 0o755 );

if ( isMac ) run( 'codesign', [ '--remove-signature', exe ] );

run( 'npx', [ '--yes', 'postject@1.0.0-alpha.6', exe, 'NODE_SEA_BLOB', blob,
	'--sentinel-fuse', 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2',
	...( isMac ? [ '--macho-segment-name', 'NODE_SEA' ] : [] ) ] );

if ( isMac ) run( 'codesign', [ '--sign', '-', exe ] );

console.log( `\nExécutable prêt : ${ exe } (${ Object.keys( assets ).length } fichiers embarqués)` );
