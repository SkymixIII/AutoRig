// Point d'entrée de l'exécutable autonome (Node « Single Executable Application »).
// L'appli construite (dist/) est embarquée dans l'exécutable : un double-clic
// lance un petit serveur local et ouvre le navigateur. Aucune installation requise.
const http = require( 'node:http' );
const path = require( 'node:path' );
const { exec } = require( 'node:child_process' );

let sea = null;
try {

	sea = require( 'node:sea' );
	if ( ! sea.isSea() ) sea = null;

} catch ( e ) { /* lancé avec node directement */ }

const fs = require( 'node:fs' );
const distDir = path.join( __dirname, '..', 'dist' );

function readAsset( name ) {

	if ( sea ) {

		try {

			return Buffer.from( sea.getAsset( name ) );

		} catch ( e ) {

			return null;

		}

	}

	const file = path.normalize( path.join( distDir, name ) );
	if ( ! file.startsWith( distDir ) ) return null;
	try {

		return fs.readFileSync( file );

	} catch ( e ) {

		return null;

	}

}

const TYPES = {
	'.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
	'.wasm': 'application/wasm', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.txt': 'text/plain',
};

const server = http.createServer( ( req, res ) => {

	let name = decodeURIComponent( req.url.split( '?' )[ 0 ] ).replace( /^\/+/, '' );
	if ( name === '' || name.endsWith( '/' ) ) name += 'index.html';
	const data = readAsset( name );
	if ( ! data ) {

		res.writeHead( 404 ).end( 'Introuvable' );
		return;

	}

	res.writeHead( 200, { 'Content-Type': TYPES[ path.extname( name ) ] || 'application/octet-stream' } ).end( data );

} );

function start( port ) {

	server.once( 'error', ( err ) => {

		if ( err.code === 'EADDRINUSE' && port !== 0 ) start( 0 ); // port occupé : port libre au hasard
		else throw err;

	} );

	server.listen( port, '127.0.0.1', () => {

		const url = `http://localhost:${ server.address().port }/`;
		console.log( 'AutoRig est lancé : ' + url );
		console.log( 'Garde cette fenêtre ouverte pendant l\'utilisation. Ferme-la (ou Ctrl+C) pour quitter.' );
		if ( ! process.env.NO_BROWSER ) {

			const cmd = process.platform === 'win32' ? `start "" "${ url }"` : process.platform === 'darwin' ? `open "${ url }"` : `xdg-open "${ url }"`;
			exec( cmd, () => {} );

		}

	} );

}

start( Number( process.env.PORT ) || 5173 );
