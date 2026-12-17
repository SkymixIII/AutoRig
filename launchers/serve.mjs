// Petit serveur local sans dépendance : les navigateurs refusent les modules
// JavaScript et le WebAssembly ouverts en file://, il faut donc un serveur.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { exec } from 'node:child_process';

const root = fileURLToPath( new URL( '.', import.meta.url ) );
const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml' };
const port = Number( process.env.PORT ) || 5173;

createServer( async ( req, res ) => {

	let path = decodeURIComponent( req.url.split( '?' )[ 0 ] );
	if ( path.endsWith( '/' ) ) path += 'index.html';
	const file = normalize( join( root, path ) );
	if ( ! file.startsWith( root ) ) return res.writeHead( 403 ).end();
	try {

		const data = await readFile( file );
		res.writeHead( 200, { 'Content-Type': types[ extname( file ) ] || 'application/octet-stream' } ).end( data );

	} catch {

		res.writeHead( 404 ).end( 'Introuvable' );

	}

} ).listen( port, '127.0.0.1', () => {

	const url = `http://localhost:${ port }/`;
	console.log( `AutoRig : ${ url }  (Ctrl+C pour arrêter)` );
	const open = process.platform === 'win32' ? `start "" "${ url }"` : process.platform === 'darwin' ? `open "${ url }"` : `xdg-open "${ url }"`;
	exec( open, () => {} );

} );
