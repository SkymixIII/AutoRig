import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { KTX2Loader } from 'three/examples/jsm/loaders/KTX2Loader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { MTLLoader } from 'three/examples/jsm/loaders/MTLLoader.js';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { ColladaLoader } from 'three/examples/jsm/loaders/ColladaLoader.js';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { PLYLoader } from 'three/examples/jsm/loaders/PLYLoader.js';
import { ThreeMFLoader } from 'three/examples/jsm/loaders/3MFLoader.js';
import { USDLoader } from 'three/examples/jsm/loaders/USDLoader.js';
import { TDSLoader } from 'three/examples/jsm/loaders/TDSLoader.js';
import { VRMLLoader } from 'three/examples/jsm/loaders/VRMLLoader.js';
import { AMFLoader } from 'three/examples/jsm/loaders/AMFLoader.js';
import { LWOLoader } from 'three/examples/jsm/loaders/LWOLoader.js';
import { TGALoader } from 'three/examples/jsm/loaders/TGALoader.js';
import { TIFFLoader } from 'three/examples/jsm/loaders/TIFFLoader.js';
import { loadWithAssimp, ASSIMP_EXTS } from './assimp.js';

/** Formats lus directement par Three.js, par ordre de priorité pour choisir le fichier principal. */
const NATIVE_EXTS = [ 'gltf', 'glb', 'fbx', 'obj', 'dae', 'usdz', 'usda', 'usdc', 'usd', '3mf', '3ds', 'ply', 'stl', 'wrl', 'amf', 'lwo' ];

export const IMPORT_EXTS = [ ...NATIVE_EXTS, ...ASSIMP_EXTS.filter( ( e ) => ! NATIVE_EXTS.includes( e ) ) ];

/** Formats « Z vers le haut » par convention (impression 3D) : on les redresse en Y-up. */
export const Z_UP_EXTS = [ 'stl', 'ply', '3mf', 'amf' ];

export function pickMainFile( fileSet ) {

	for ( const ext of IMPORT_EXTS ) {

		const f = fileSet.files.find( ( x ) => x.ext === ext );
		if ( f ) return f;

	}

	return null;

}

let ktx2Loader = null;

/**
 * Charge le modèle principal d'un FileSet.
 * @returns {Promise<{object: THREE.Object3D, animations: THREE.AnimationClip[], main: object, warnings: string[]}>}
 */
export async function loadFileSet( fileSet, { renderer } = {} ) {

	const main = pickMainFile( fileSet );
	if ( ! main ) {

		const names = fileSet.files.map( ( f ) => f.name ).join( ', ' ) || '(aucun)';
		throw new Error( `Aucun modèle 3D reconnu parmi : ${ names }` );

	}

	const warnings = [];
	const manager = new THREE.LoadingManager();
	manager.setURLModifier( fileSet.urlModifier() );
	manager.addHandler( /\.tga$/i, new TGALoader( manager ) );
	manager.addHandler( /\.tiff?$/i, new TIFFLoader( manager ) );
	const pending = trackManager( manager, ( url ) => {

		const name = decodeURIComponent( url.split( /[?#]/ )[ 0 ].replace( /\\/g, '/' ).split( '/' ).pop() );
		if ( ! url.startsWith( 'blob:' ) ) warnings.push( `Fichier référencé introuvable : ${ name } (ajoute-le au dépôt, ou dépose un .zip complet)` );
		else warnings.push( `Impossible de lire : ${ name }` );

	} );

	const buffer = toArrayBuffer( main.data );
	const text = () => new TextDecoder().decode( main.data );
	let object;
	let animations = [];

	switch ( main.ext ) {

		case 'gltf':
		case 'glb': {

			const loader = new GLTFLoader( manager );
			// les décodeurs Draco / Basis sont fournis par three (empaquetés par Vite)
			loader.setDRACOLoader( new DRACOLoader( manager ) );
			loader.setMeshoptDecoder( MeshoptDecoder );
			if ( renderer ) {

				if ( ! ktx2Loader ) ktx2Loader = new KTX2Loader().detectSupport( renderer );
				loader.setKTX2Loader( ktx2Loader );

			}

			const gltf = await new Promise( ( res, rej ) => loader.parse( main.ext === 'glb' ? buffer : text(), '', res, rej ) );
			object = gltf.scene || gltf.scenes[ 0 ];
			animations = gltf.animations || [];
			break;

		}

		case 'obj': {

			const source = text();
			const loader = new OBJLoader( manager );
			const mtlNames = [ ...source.matchAll( /^\s*mtllib\s+(.+?)\s*$/gm ) ].map( ( m ) => m[ 1 ] );
			let mtlFiles = mtlNames.map( ( n ) => fileSet.find( n ) ).filter( Boolean );
			if ( mtlFiles.length === 0 ) mtlFiles = fileSet.byExt( 'mtl' );
			if ( mtlNames.length > 0 && mtlFiles.length === 0 ) warnings.push( `Fichier matériaux introuvable : ${ mtlNames.join( ', ' ) }` );

			if ( mtlFiles.length > 0 ) {

				const mtlText = mtlFiles.map( ( f ) => new TextDecoder().decode( f.data ) ).join( '\n' );
				const materials = new MTLLoader( manager ).parse( mtlText, '' );
				materials.preload();
				loader.setMaterials( materials );

			}

			object = loader.parse( source );
			break;

		}

		case 'fbx':
			object = new FBXLoader( manager ).parse( buffer, '' );
			animations = object.animations || [];
			break;

		case 'dae': {

			const collada = new ColladaLoader( manager ).parse( text(), '' );
			object = collada.scene;
			animations = object.animations || [];
			break;

		}

		case 'stl': {

			const geometry = new STLLoader( manager ).parse( buffer );
			const material = new THREE.MeshStandardMaterial( { color: 0xb8b8b8, roughness: 0.6, metalness: 0 } );
			if ( geometry.hasColors ) {

				material.vertexColors = true;
				material.color.set( 0xffffff );

			}

			object = new THREE.Mesh( geometry, material );
			object.name = stripExt( main.name );
			break;

		}

		case 'ply':
			object = loadPLY( main, fileSet, manager, warnings );
			break;

		case '3mf':
			object = new ThreeMFLoader( manager ).parse( buffer );
			break;

		case 'usdz':
		case 'usda':
		case 'usdc':
		case 'usd':
			object = await new Promise( ( res, rej ) => {

				const loader = new USDLoader( manager );
				const result = loader.parse( buffer, '', res, rej );
				// anciennes versions : retour synchrone
				if ( result && result.isObject3D && result.children.length ) res( result );

			} );
			break;

		case '3ds':
			object = new TDSLoader( manager ).parse( buffer, '' );
			break;

		case 'wrl':
			object = new VRMLLoader( manager ).parse( text(), '' );
			break;

		case 'amf':
			object = new AMFLoader( manager ).parse( buffer );
			break;

		case 'lwo': {

			const lwo = new LWOLoader( manager ).parse( buffer, '', stripExt( main.name ) );
			object = new THREE.Group();
			lwo.meshes.forEach( ( m ) => object.add( m ) );
			break;

		}

		default: {

			// Tous les autres formats passent par assimp (WebAssembly), converti en glTF.
			const glb = await loadWithAssimp( fileSet, warnings );
			const loader = new GLTFLoader( manager );
			const gltf = await new Promise( ( res, rej ) => loader.parse( glb, '', res, rej ) );
			object = gltf.scene;
			animations = gltf.animations || [];

		}

	}

	await pending();

	if ( Z_UP_EXTS.includes( main.ext ) ) {

		const wrapper = new THREE.Group();
		wrapper.name = object.name || stripExt( main.name );
		object.rotation.x -= Math.PI / 2;
		wrapper.add( object );
		object = wrapper;

	}

	object.name = object.name || stripExt( main.name );
	object.updateMatrixWorld( true );

	return { object, animations, main, warnings: [ ...new Set( warnings ) ] };

}

/** PLY : couleurs de sommets + texture éventuelle (convention MeshLab « comment TextureFile »). */
function loadPLY( main, fileSet, manager, warnings ) {

	const geometry = new PLYLoader( manager ).parse( toArrayBuffer( main.data ) );
	const head = new TextDecoder().decode( main.data.subarray( 0, Math.min( main.data.length, 4096 ) ) );
	const texMatch = head.split( 'end_header' )[ 0 ].match( /comment\s+TextureFile\s+(.+?)\s*$/m );

	const material = new THREE.MeshStandardMaterial( { color: 0xb8b8b8, roughness: 0.6, metalness: 0 } );
	if ( geometry.hasAttribute( 'color' ) ) {

		material.vertexColors = true;
		material.color.set( 0xffffff );

	}

	if ( texMatch && geometry.hasAttribute( 'uv' ) ) {

		const file = fileSet.find( texMatch[ 1 ] );
		if ( file ) {

			material.map = new THREE.TextureLoader( manager ).load( fileSet.urlFor( file ) );
			material.map.colorSpace = THREE.SRGBColorSpace;
			material.map.wrapS = material.map.wrapT = THREE.RepeatWrapping;
			material.vertexColors = false; // la texture fait foi, les couleurs de sommets sont un repli
			material.color.set( 0xffffff );

		} else {

			warnings.push( `Texture PLY introuvable : ${ texMatch[ 1 ] }` );

		}

	}

	if ( ! geometry.hasAttribute( 'normal' ) && geometry.index ) geometry.computeVertexNormals();

	const mesh = geometry.index || geometry.attributes.position.count % 3 === 0
		? new THREE.Mesh( geometry, material )
		: new THREE.Points( geometry, new THREE.PointsMaterial( { size: 0.01, vertexColors: material.vertexColors } ) );
	mesh.name = stripExt( main.name );
	return mesh;

}

function trackManager( manager, onError ) {

	let pending = 0;
	let waiters = [];
	const start = manager.itemStart.bind( manager );
	const end = manager.itemEnd.bind( manager );
	const error = manager.itemError.bind( manager );

	manager.itemStart = ( url ) => {

		pending ++;
		start( url );

	};

	manager.itemEnd = ( url ) => {

		end( url );
		pending --;
		if ( pending <= 0 ) {

			const w = waiters;
			waiters = [];
			w.forEach( ( r ) => r() );

		}

	};

	manager.itemError = ( url ) => {

		onError( url );
		error( url );

	};

	return async () => {

		// laisse partir les chargements asynchrones déclenchés par le parseur
		await new Promise( ( r ) => setTimeout( r, 30 ) );
		if ( pending > 0 ) await Promise.race( [
			new Promise( ( r ) => waiters.push( r ) ),
			new Promise( ( r ) => setTimeout( r, 30000 ) ),
		] );

	};

}

function toArrayBuffer( u8 ) {

	return u8.byteOffset === 0 && u8.byteLength === u8.buffer.byteLength
		? u8.buffer
		: u8.buffer.slice( u8.byteOffset, u8.byteOffset + u8.byteLength );

}

function stripExt( name ) {

	const i = name.lastIndexOf( '.' );
	return i >= 0 ? name.slice( 0, i ) : name;

}
