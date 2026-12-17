import * as THREE from 'three';
import { blobNames } from './fileset.js';

/** Identifie l'image réelle d'une texture (plusieurs Texture peuvent partager le même fichier). */
export function textureKey( tex ) {

	const src = tex.image && typeof tex.image.src === 'string' && tex.image.src;
	return src || ( tex.source ? tex.source.uuid : tex.uuid );

}

/** Conversions Phong ↔ PBR, mêmes formules que les importeurs de Blender. */
export const shininessToRoughness = ( ns ) => 1 - Math.sqrt( Math.min( 900, Math.max( 0, ns ) ) ) / 30;
export const roughnessToShininess = ( r ) => Math.pow( 30 * ( 1 - Math.min( 1, Math.max( 0, r ) ) ), 2 );

/**
 * Représentation intermédiaire, neutre, d'une scène Three.js, utilisée par les
 * écrivains « maison » (OBJ, FBX, DAE, 3MF, PLY, STL) :
 *
 *  - meshes    : sommets déjà placés dans le repère monde (pose courante,
 *                skinning et morph targets appliqués), normales, UV, couleurs,
 *                triangles regroupés par matériau ;
 *  - materials : couleur, opacité, émissif, rugosité… + index des textures ;
 *  - textures  : images ré-encodées en PNG (sans perte), avec leurs pixels.
 *
 * Convention UV de sortie : origine en BAS à gauche de l'image, l'image étant
 * écrite telle quelle (c'est la convention d'OBJ, FBX, Collada, 3MF et PLY).
 * Les UV glTF (origine en haut) sont donc retournés ici, et les transformations
 * de texture (offset / repeat / rotation) sont appliquées.
 */
export async function extractScene( root, { zUp = false, needPixels = false } = {} ) {

	root.updateMatrixWorld( true );

	const materials = [];
	const materialIndex = new Map();
	const textures = [];
	const textureIndex = new Map();
	const meshes = [];
	const warnings = [];
	const usedNames = new Set();

	const texturePromises = [];

	function addTexture( tex, hint ) {

		if ( ! tex || ! tex.image ) return - 1;
		const key = textureKey( tex );
		if ( textureIndex.has( key ) ) return textureIndex.get( key );

		if ( tex.isCompressedTexture ) {

			warnings.push( `Texture compressée (KTX2/DDS) « ${ tex.name || hint } » : impossible de la ré-encoder, elle est ignorée.` );
			textureIndex.set( key, - 1 );
			return - 1;

		}

		const index = textures.length;
		const name = uniqueName( sanitize( textureBaseName( tex ) || hint ), usedNames ) + '.png';
		const entry = { name, png: null, width: 0, height: 0, pixels: null, hasAlpha: false };
		textures.push( entry );
		textureIndex.set( key, index );

		texturePromises.push( textureToPNG( tex, needPixels ).then( ( r ) => {

			if ( ! r ) {

				warnings.push( `Texture illisible : ${ name }` );
				return;

			}

			Object.assign( entry, r );

		} ) );

		return index;

	}

	function addMaterial( m ) {

		if ( materialIndex.has( m ) ) return materialIndex.get( m );
		const index = materials.length;
		const name = sanitize( m.name ) || `Material_${ index }`;
		materials.push( describeMaterial( m, name, addTexture ) );
		materialIndex.set( m, index );
		return index;

	}

	const v = new THREE.Vector3();
	const n = new THREE.Vector3();
	const normalMatrix = new THREE.Matrix3();
	const instanceMatrix = new THREE.Matrix4();
	const color = new THREE.Color();
	const meshNames = new Set();
	let skippedPoints = 0;

	root.traverseVisible( ( obj ) => {

		if ( obj.isPoints || obj.isLine ) skippedPoints ++;
		if ( ! obj.isMesh || ! obj.geometry || ! obj.geometry.attributes.position ) return;

		const geometry = obj.geometry;
		const position = geometry.attributes.position;
		const count = position.count;

		let normalAttr = geometry.attributes.normal;
		if ( ! normalAttr ) {

			const g = geometry.clone();
			g.computeVertexNormals();
			normalAttr = g.attributes.normal;

		}

		const uvAttr = geometry.attributes.uv;
		const colorAttr = geometry.attributes.color;
		const mats = Array.isArray( obj.material ) ? obj.material : [ obj.material ];

		// vertices en pose courante (skinning + morphs), repère local
		const local = new Float32Array( count * 3 );
		for ( let i = 0; i < count; i ++ ) {

			obj.getVertexPosition( i, v );
			local[ i * 3 ] = v.x; local[ i * 3 + 1 ] = v.y; local[ i * 3 + 2 ] = v.z;

		}

		// UV dans la convention « origine en bas »
		let uvs = null;
		if ( uvAttr ) {

			const mapMat = mats.find( ( m ) => m && m.map ) || null;
			const map = mapMat ? mapMat.map : null;
			const flipV = map ? ! effectiveFlipY( map ) : false;
			const matrix = map && ! isIdentity3( map ) ? ( map.updateMatrix(), map.matrix ) : null;
			const uv = new THREE.Vector2();
			uvs = new Float32Array( count * 2 );
			for ( let i = 0; i < count; i ++ ) {

				uv.fromBufferAttribute( uvAttr, i );
				if ( matrix ) uv.applyMatrix3( matrix );
				uvs[ i * 2 ] = uv.x;
				uvs[ i * 2 + 1 ] = flipV ? 1 - uv.y : uv.y;

			}

		}

		let colors = null;
		if ( colorAttr && mats.some( ( m ) => m && m.vertexColors ) ) {

			colors = new Float32Array( count * 3 );
			for ( let i = 0; i < count; i ++ ) {

				color.setRGB( colorAttr.getX( i ), colorAttr.getY( i ), colorAttr.getZ( i ) );
				color.convertLinearToSRGB();
				colors[ i * 3 ] = color.r; colors[ i * 3 + 1 ] = color.g; colors[ i * 3 + 2 ] = color.b;

			}

		}

		// triangles par matériau
		const index = geometry.index;
		const indexCount = index ? index.count : count;
		const groups = geometry.groups.length ? geometry.groups : [ { start: 0, count: indexCount, materialIndex: 0 } ];
		const byMaterial = new Map();
		for ( const g of groups ) {

			const m = mats[ g.materialIndex ?? 0 ] || mats[ 0 ];
			if ( ! m ) continue;
			const mi = addMaterial( m );
			if ( ! byMaterial.has( mi ) ) byMaterial.set( mi, [] );
			const list = byMaterial.get( mi );
			const end = Math.min( g.start + g.count, indexCount );
			for ( let i = g.start; i + 2 < end; i += 3 ) {

				list.push(
					index ? index.getX( i ) : i,
					index ? index.getX( i + 1 ) : i + 1,
					index ? index.getX( i + 2 ) : i + 2,
				);

			}

		}

		const worldMatrices = [];
		if ( obj.isInstancedMesh ) {

			for ( let k = 0; k < obj.count; k ++ ) {

				obj.getMatrixAt( k, instanceMatrix );
				worldMatrices.push( obj.matrixWorld.clone().multiply( instanceMatrix ) );

			}

		} else {

			worldMatrices.push( obj.matrixWorld );

		}

		worldMatrices.forEach( ( world, k ) => {

			normalMatrix.getNormalMatrix( world );
			const flip = world.determinant() < 0;
			const positions = new Float32Array( count * 3 );
			const normals = new Float32Array( count * 3 );

			for ( let i = 0; i < count; i ++ ) {

				v.fromArray( local, i * 3 ).applyMatrix4( world );
				n.fromBufferAttribute( normalAttr, i ).applyMatrix3( normalMatrix ).normalize();
				if ( zUp ) {

					v.set( v.x, - v.z, v.y );
					n.set( n.x, - n.z, n.y );

				}

				v.toArray( positions, i * 3 );
				n.toArray( normals, i * 3 );

			}

			const outGroups = [];
			for ( const [ material, list ] of byMaterial ) {

				const indices = new Uint32Array( list );
				if ( flip ) for ( let i = 0; i < indices.length; i += 3 ) {

					const t = indices[ i + 1 ];
					indices[ i + 1 ] = indices[ i + 2 ];
					indices[ i + 2 ] = t;

				}

				if ( indices.length ) outGroups.push( { material, indices } );

			}

			if ( outGroups.length === 0 ) return;
			const base = sanitize( obj.name ) || 'Mesh';
			meshes.push( {
				name: uniqueName( worldMatrices.length > 1 ? `${ base }_${ k }` : base, meshNames ),
				positions, normals, uvs, colors, groups: outGroups,
			} );

		} );

	} );

	if ( skippedPoints ) warnings.push( `${ skippedPoints } objet(s) points/lignes ignoré(s) (seules les surfaces sont converties).` );

	await Promise.all( texturePromises );

	return { meshes, materials, textures, warnings };

}

function describeMaterial( m, name, addTexture ) {

	const srgb = ( c, fallback ) => c ? c.getRGB( new THREE.Color(), THREE.SRGBColorSpace ).toArray() : fallback;
	// Les formats « Phong » n'ont pas de texture rugosité/métal : on garde une
	// valeur moyenne représentative (canal G = rugosité, B = métal, norme glTF).
	let roughness = m.roughness !== undefined ? m.roughness
		: m.shininess !== undefined ? shininessToRoughness( m.shininess ) : 1;
	let metalness = m.metalness ?? 0;
	if ( m.roughnessMap ) roughness *= averageChannel( m.roughnessMap, 1 ) ?? 1;
	if ( m.metalnessMap ) metalness *= averageChannel( m.metalnessMap, 2 ) ?? 1;
	const shininess = m.shininess !== undefined ? m.shininess : roughnessToShininess( roughness );
	const specular = m.specular ? srgb( m.specular ) : new Array( 3 ).fill( m.isMeshBasicMaterial ? 0 : ( 1 - roughness ) * 0.5 );
	const tex = ( t, slot ) => addTexture( t, `${ name }_${ slot }` );

	return {
		name,
		color: srgb( m.color, [ 1, 1, 1 ] ),
		opacity: m.opacity ?? 1,
		transparent: !! m.transparent || ( m.opacity ?? 1 ) < 1,
		alphaTest: m.alphaTest || 0,
		doubleSided: m.side === THREE.DoubleSide,
		emissive: srgb( m.emissive, [ 0, 0, 0 ] ).map( ( x ) => x * ( m.emissiveIntensity ?? 1 ) ),
		roughness,
		metalness,
		shininess,
		specular,
		vertexColors: !! m.vertexColors,
		unlit: !! m.isMeshBasicMaterial,
		map: tex( m.map, 'baseColor' ),
		normalMap: tex( m.normalMap, 'normal' ),
		emissiveMap: tex( m.emissiveMap, 'emissive' ),
		alphaMap: tex( m.alphaMap, 'alpha' ),
	};

}

function averageChannel( tex, channel ) {

	const src = textureToCanvas( tex );
	if ( ! src ) return null;
	const c = document.createElement( 'canvas' );
	c.width = c.height = 32;
	const ctx = c.getContext( '2d', { willReadFrequently: true } );
	ctx.drawImage( src, 0, 0, 32, 32 );
	const d = ctx.getImageData( 0, 0, 32, 32 ).data;
	let sum = 0;
	for ( let i = channel; i < d.length; i += 4 ) sum += d[ i ];
	return sum / ( d.length / 4 ) / 255;

}

/** ImageBitmap ignore flipY au moment de l'envoi au GPU. */
export function effectiveFlipY( tex ) {

	if ( typeof ImageBitmap !== 'undefined' && tex.image instanceof ImageBitmap ) return false;
	return !! tex.flipY;

}

function isIdentity3( tex ) {

	return tex.offset.x === 0 && tex.offset.y === 0 && tex.repeat.x === 1 && tex.repeat.y === 1 && tex.rotation === 0;

}

function textureBaseName( tex ) {

	if ( tex.name ) return tex.name.replace( /\.[a-z0-9]+$/i, '' );
	const src = tex.image && tex.image.src;
	if ( src && blobNames.has( src ) ) return blobNames.get( src ).replace( /\.[a-z0-9]+$/i, '' );
	if ( src && ! /^(blob|data):/.test( src ) ) return decodeURIComponent( src.split( /[?#]/ )[ 0 ].split( '/' ).pop() ).replace( /\.[a-z0-9]+$/i, '' );
	if ( tex.userData && tex.userData.mimeType ) return '';
	return '';

}

/** Dessine l'image source d'une texture, telle quelle (sans retournement), dans un canvas. */
export function textureToCanvas( tex ) {

	const image = tex && tex.image;
	if ( ! image ) return null;
	const width = image.width || image.videoWidth || 0;
	const height = image.height || image.videoHeight || 0;
	if ( ! width || ! height || tex.isCompressedTexture ) return null;

	const canvas = document.createElement( 'canvas' );
	canvas.width = width;
	canvas.height = height;
	const ctx = canvas.getContext( '2d', { willReadFrequently: true } );

	if ( image.data ) {

		const rgba = dataToRGBA( image.data, width, height, tex );
		if ( ! rgba ) return null;
		ctx.putImageData( new ImageData( rgba, width, height ), 0, 0 );

	} else {

		try {

			ctx.drawImage( image, 0, 0, width, height );

		} catch ( e ) {

			return null;

		}

	}

	return canvas;

}

/** Encode l'image source d'une texture en PNG (sans perte). */
export async function textureToPNG( tex, needPixels = false ) {

	const canvas = textureToCanvas( tex );
	if ( ! canvas ) return null;
	const { width, height } = canvas;
	const pixels = canvas.getContext( '2d' ).getImageData( 0, 0, width, height );
	let hasAlpha = false;
	for ( let i = 3; i < pixels.data.length; i += 4 ) if ( pixels.data[ i ] < 255 ) {

		hasAlpha = true;
		break;

	}

	const blob = await new Promise( ( r ) => canvas.toBlob( r, 'image/png' ) );
	const png = new Uint8Array( await blob.arrayBuffer() );
	return { png, width, height, hasAlpha, pixels: needPixels ? pixels : null };

}

function dataToRGBA( data, width, height, tex ) {

	const n = width * height;
	const channels = Math.round( data.length / n );
	if ( ! channels || channels > 4 ) return null;
	const out = new Uint8ClampedArray( n * 4 );
	const isFloat = data instanceof Float32Array;
	const isHalf = tex.type === THREE.HalfFloatType && data instanceof Uint16Array;
	const conv = ( x ) => isHalf ? THREE.DataUtils.fromHalfFloat( x ) * 255 : isFloat ? x * 255 : data.BYTES_PER_ELEMENT === 2 ? x / 257 : x;

	for ( let i = 0; i < n; i ++ ) {

		for ( let c = 0; c < 4; c ++ ) {

			if ( c < channels ) out[ i * 4 + c ] = conv( data[ i * channels + c ] );
			else out[ i * 4 + c ] = c === 3 ? 255 : out[ i * 4 ];

		}

	}

	return out;

}

export function sanitize( s ) {

	return ( s || '' ).normalize( 'NFD' ).replace( /[̀-ͯ]/g, '' ).replace( /[^A-Za-z0-9_\-.]+/g, '_' ).replace( /^_+|_+$/g, '' ).slice( 0, 60 );

}

export function uniqueName( base, used ) {

	let name = base || 'item';
	let i = 1;
	while ( used.has( name.toLowerCase() ) ) name = `${ base }_${ i ++ }`;
	used.add( name.toLowerCase() );
	return name;

}

/** Fusionne tous les maillages (pour STL / PLY, qui n'ont qu'un seul objet). */
export function mergeMeshes( meshes ) {

	let vCount = 0;
	let tCount = 0;
	for ( const m of meshes ) {

		vCount += m.positions.length / 3;
		for ( const g of m.groups ) tCount += g.indices.length / 3;

	}

	const positions = new Float32Array( vCount * 3 );
	const normals = new Float32Array( vCount * 3 );
	const uvs = new Float32Array( vCount * 2 );
	const triangles = new Uint32Array( tCount * 3 );
	const triMaterial = new Int32Array( tCount );
	const vertexMesh = new Int32Array( vCount );
	let vo = 0;
	let to = 0;

	meshes.forEach( ( m, mi ) => {

		const n = m.positions.length / 3;
		positions.set( m.positions, vo * 3 );
		normals.set( m.normals, vo * 3 );
		if ( m.uvs ) uvs.set( m.uvs, vo * 2 );
		vertexMesh.fill( mi, vo, vo + n );
		for ( const g of m.groups ) {

			for ( let i = 0; i < g.indices.length; i += 3 ) {

				triangles[ to * 3 ] = g.indices[ i ] + vo;
				triangles[ to * 3 + 1 ] = g.indices[ i + 1 ] + vo;
				triangles[ to * 3 + 2 ] = g.indices[ i + 2 ] + vo;
				triMaterial[ to ] = g.material;
				to ++;

			}

		}

		vo += n;

	} );

	return { positions, normals, uvs, triangles, triMaterial, vertexMesh, vertexCount: vCount, triangleCount: tCount };

}
