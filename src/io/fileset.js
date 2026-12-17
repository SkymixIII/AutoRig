import { unzipSync } from 'fflate';

/**
 * Ensemble de fichiers « virtuel » : le modèle principal + ses dépendances
 * (MTL, textures, .bin…). Les références entre fichiers sont résolues par
 * chemin puis par nom de fichier, sans tenir compte de la casse.
 */
export class FileSet {

	constructor() {

		this.files = []; // { path, name, ext, data: Uint8Array }
		this._urls = new Map();

	}

	add( path, data ) {

		path = path.replace( /\\/g, '/' ).replace( /^\.?\//, '' );
		if ( path.startsWith( '__MACOSX/' ) || /(^|\/)\.[^/]*$/.test( path ) ) return;
		const name = path.split( '/' ).pop();
		const ext = extOf( name );

		if ( ext === 'zip' || ext === 'kmz' ) {

			const entries = unzipSync( data );
			for ( const [ p, d ] of Object.entries( entries ) ) {

				if ( p.endsWith( '/' ) ) continue;
				this.add( p, d );

			}

			return;

		}

		this.files.push( { path, name, ext, data } );

	}

	static async fromFileList( list ) {

		const set = new FileSet();
		for ( const item of list ) {

			const file = item.file || item;
			const path = item.path || file.webkitRelativePath || file.name;
			set.add( path, new Uint8Array( await file.arrayBuffer() ) );

		}

		return set;

	}

	/** Fichiers récupérés d'un drag & drop, dossiers compris. */
	static async fromDataTransfer( dt ) {

		const items = [ ...( dt.items || [] ) ];
		const entries = items.map( ( i ) => i.webkitGetAsEntry && i.webkitGetAsEntry() ).filter( Boolean );
		if ( entries.length === 0 ) return FileSet.fromFileList( dt.files );

		const out = [];
		const walk = async ( entry, prefix ) => {

			if ( entry.isFile ) {

				const file = await new Promise( ( res, rej ) => entry.file( res, rej ) );
				out.push( { file, path: prefix + file.name } );

			} else if ( entry.isDirectory ) {

				const reader = entry.createReader();
				let batch;
				do {

					batch = await new Promise( ( res, rej ) => reader.readEntries( res, rej ) );
					for ( const e of batch ) await walk( e, prefix + entry.name + '/' );

				} while ( batch.length > 0 );

			}

		};

		for ( const e of entries ) await walk( e, '' );
		return FileSet.fromFileList( out );

	}

	/** Recherche un fichier par chemin relatif ou par simple nom. */
	find( ref ) {

		if ( ! ref ) return null;
		let clean = ref;
		try {

			clean = decodeURIComponent( ref );

		} catch ( e ) { /* garde tel quel */ }

		clean = clean.replace( /\\/g, '/' ).split( /[?#]/ )[ 0 ].replace( /^(\.\/)+/, '' ).toLowerCase();
		const base = clean.split( '/' ).pop();

		return this.files.find( ( f ) => f.path.toLowerCase() === clean ) ||
			this.files.find( ( f ) => clean.endsWith( '/' + f.path.toLowerCase() ) ) ||
			this.files.find( ( f ) => f.name.toLowerCase() === base ) ||
			// textures référencées en .tga/.tif alors que le fichier fourni est en .png/.jpg
			this.files.find( ( f ) => isImageExt( f.ext ) && stripExt( f.name.toLowerCase() ) === stripExt( base ) ) ||
			null;

	}

	urlFor( file ) {

		if ( ! this._urls.has( file ) ) {

			const blob = new Blob( [ file.data ], { type: mimeOf( file.ext ) } );
			const url = URL.createObjectURL( blob );
			this._urls.set( file, url );
			blobNames.set( url, file.name );

		}

		return this._urls.get( file );

	}

	/** Pour LoadingManager.setURLModifier : redirige vers les blobs locaux. */
	urlModifier() {

		return ( url ) => {

			if ( /^(blob:|data:)/.test( url ) ) return url;
			const f = this.find( url.replace( /^[a-z]+:\/\/[^/]*\//i, '' ) );
			return f ? this.urlFor( f ) : url;

		};

	}

	byExt( ...exts ) {

		return this.files.filter( ( f ) => exts.includes( f.ext ) );

	}

	dispose() {

		for ( const url of this._urls.values() ) {

			URL.revokeObjectURL( url );
			blobNames.delete( url );

		}

		this._urls.clear();

	}

}

/** URL blob → nom du fichier d'origine (pour nommer les textures exportées). */
export const blobNames = new Map();

export function extOf( name ) {

	const i = name.lastIndexOf( '.' );
	return i >= 0 ? name.slice( i + 1 ).toLowerCase() : '';

}

export function stripExt( name ) {

	const i = name.lastIndexOf( '.' );
	return i >= 0 ? name.slice( 0, i ) : name;

}

const IMAGE_EXTS = [ 'png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'tga', 'tif', 'tiff', 'dds', 'ktx2', 'exr', 'hdr' ];
export function isImageExt( ext ) {

	return IMAGE_EXTS.includes( ext );

}

export function mimeOf( ext ) {

	return ( {
		png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', bmp: 'image/bmp',
		gltf: 'model/gltf+json', glb: 'model/gltf-binary', obj: 'text/plain', mtl: 'text/plain',
	} )[ ext ] || 'application/octet-stream';

}
