import { zlibSync } from 'fflate';

/**
 * Écrivain FBX binaire 7.4 (lisible par Blender, Maya, 3ds Max, Unity, Unreal,
 * Three.js, Mixamo…). Les textures PNG sont EMBARQUÉES dans le fichier (nœuds
 * Video / Content) : un seul .fbx suffit, aucune texture ne peut se perdre.
 *
 * Version AutoRig : squelette (LimbNode), skin (Deformer Skin + Cluster),
 * BindPose, blendshapes (BlendShape / BlendShapeChannel / Shape) et
 * animations (AnimationStack / Layer / CurveNode / Curve).
 */

// --- Sérialisation binaire --------------------------------------------------

class Node {

	constructor( name, props = [], children = [] ) {

		this.name = name;
		this.props = props; // [type, value]
		this.children = children;

	}

	add( child ) {

		this.children.push( child );
		return child;

	}

}

const enc = new TextEncoder();

const P = {
	I: ( v ) => [ 'I', v ],
	L: ( v ) => [ 'L', v ],
	D: ( v ) => [ 'D', v ],
	S: ( v ) => [ 'S', v ],
	C: ( v ) => [ 'C', v ],
	R: ( v ) => [ 'R', v ],
	d: ( v ) => [ 'd', v ],
	i: ( v ) => [ 'i', v ],
	f: ( v ) => [ 'f', v ],
	l: ( v ) => [ 'l', v ],
};

function encodeProp( [ type, value ] ) {

	switch ( type ) {

		case 'I': {

			const b = new Uint8Array( 5 );
			b[ 0 ] = 73;
			new DataView( b.buffer ).setInt32( 1, value, true );
			return b;

		}

		case 'L': {

			const b = new Uint8Array( 9 );
			b[ 0 ] = 76;
			new DataView( b.buffer ).setBigInt64( 1, BigInt( value ), true );
			return b;

		}

		case 'D': {

			const b = new Uint8Array( 9 );
			b[ 0 ] = 68;
			new DataView( b.buffer ).setFloat64( 1, value, true );
			return b;

		}

		case 'C': return new Uint8Array( [ 67, value ? 1 : 0 ] );

		case 'S':
		case 'R': {

			const bytes = type === 'S' ? ( typeof value === 'string' ? enc.encode( value ) : value ) : value;
			const b = new Uint8Array( 5 + bytes.length );
			b[ 0 ] = type.charCodeAt( 0 );
			new DataView( b.buffer ).setUint32( 1, bytes.length, true );
			b.set( bytes, 5 );
			return b;

		}

		case 'd':
		case 'i':
		case 'f':
		case 'l': {

			const typed = type === 'd' ? Float64Array.from( value ) : type === 'f' ? Float32Array.from( value )
				: type === 'l' ? BigInt64Array.from( value, ( x ) => BigInt( x ) ) : Int32Array.from( value );
			const raw = new Uint8Array( typed.buffer );
			const compress = raw.length > 128;
			const payload = compress ? zlibSync( raw, { level: 6 } ) : raw;
			const b = new Uint8Array( 13 + payload.length );
			const dv = new DataView( b.buffer );
			b[ 0 ] = type.charCodeAt( 0 );
			dv.setUint32( 1, typed.length, true );
			dv.setUint32( 5, compress ? 1 : 0, true );
			dv.setUint32( 9, payload.length, true );
			b.set( payload, 13 );
			return b;

		}

	}

	throw new Error( 'Type FBX inconnu ' + type );

}

class Writer {

	constructor() {

		this.chunks = [];
		this.offset = 0;

	}

	push( u8 ) {

		this.chunks.push( u8 );
		this.offset += u8.length;

	}

	u32( v ) {

		const b = new Uint8Array( 4 );
		new DataView( b.buffer ).setUint32( 0, v, true );
		this.push( b );

	}

	node( node ) {

		const props = node.props.map( encodeProp );
		const propLen = props.reduce( ( s, p ) => s + p.length, 0 );
		const name = enc.encode( node.name );
		const headerAt = this.chunks.length;
		const header = new Uint8Array( 13 + name.length );
		this.push( header );
		props.forEach( ( p ) => this.push( p ) );
		if ( node.children.length ) {

			node.children.forEach( ( c ) => this.node( c ) );
			this.push( new Uint8Array( 13 ) ); // null record

		}

		const dv = new DataView( header.buffer );
		dv.setUint32( 0, this.offset, true );
		dv.setUint32( 4, node.props.length, true );
		dv.setUint32( 8, propLen, true );
		header[ 12 ] = name.length;
		header.set( name, 13 );
		void headerAt;

	}

	result() {

		const out = new Uint8Array( this.offset );
		let o = 0;
		for ( const c of this.chunks ) {

			out.set( c, o );
			o += c.length;

		}

		return out;

	}

}

// Constantes reprises de l'exportateur FBX de Blender (cohérence FileId / CreationTime / pied de fichier)
const FILE_ID = new Uint8Array( [ 0x28, 0xb3, 0x2a, 0xeb, 0xb6, 0x24, 0xcc, 0xc2, 0xbf, 0xc8, 0xb0, 0x2a, 0xa9, 0x2b, 0xfc, 0xf1 ] );
const FOOT_ID = new Uint8Array( [ 0xfa, 0xbc, 0xab, 0x09, 0xd0, 0xc8, 0xd4, 0x66, 0xb1, 0x76, 0xfb, 0x83, 0x1c, 0xf7, 0x26, 0x7e ] );
const FOOT_MAGIC = new Uint8Array( [ 0xf8, 0x5a, 0x8c, 0x6a, 0xde, 0xf5, 0xd9, 0x7e, 0xec, 0xe9, 0x0c, 0xe3, 0x75, 0x8f, 0x29, 0x0b ] );
const VERSION = 7400;

function serialize( roots ) {

	const w = new Writer();
	w.push( enc.encode( 'Kaydara FBX Binary  \0' ) );
	w.push( new Uint8Array( [ 0x1a, 0x00 ] ) );
	w.u32( VERSION );
	roots.forEach( ( n ) => w.node( n ) );
	w.push( new Uint8Array( 13 ) );

	// pied de fichier
	w.push( FOOT_ID );
	w.push( new Uint8Array( 4 ) );
	let pad = ( ( w.offset + 15 ) & ~ 15 ) - w.offset;
	if ( pad === 0 ) pad = 16;
	w.push( new Uint8Array( pad ) );
	w.u32( VERSION );
	w.push( new Uint8Array( 120 ) );
	w.push( FOOT_MAGIC );
	return w.result();

}

// --- Construction de la scène FBX ------------------------------------------

const p70 = ( list ) => new Node( 'Properties70', [], list.map( ( p ) => new Node( 'P', p ) ) );
const pNum = ( name, type, value, flags = 'A' ) => [ P.S( name ), P.S( type ), P.S( type === 'double' ? 'Number' : '' ), P.S( flags ), P.D( value ) ];
const pVec = ( name, type, v, flags = 'A' ) => [ P.S( name ), P.S( type ), P.S( type === 'Color' ? '' : type === 'Lcl Translation' || type === 'Lcl Rotation' || type === 'Lcl Scaling' ? '' : 'Vector' ), P.S( flags ), P.D( v[ 0 ] ), P.D( v[ 1 ] ), P.D( v[ 2 ] ) ];
const pInt = ( name, type, value ) => [ P.S( name ), P.S( type ), P.S( type === 'int' ? 'Integer' : '' ), P.S( '' ), P.I( value ) ];
const pStr = ( name, value ) => [ P.S( name ), P.S( 'KString' ), P.S( '' ), P.S( '' ), P.S( value ) ];
const objName = ( name, cls ) => P.S( enc.encode( name + '\0\x01' + cls ) );

export function writeFBX( data, baseName, rig = null ) {

	let nextId = 1000000;
	const id = () => nextId ++;

	const objects = new Node( 'Objects' );
	const connections = new Node( 'Connections' );
	const C = ( type, child, parent, prop ) => connections.add( new Node( 'C', prop
		? [ P.S( type ), P.L( child ), P.L( parent ), P.S( prop ) ]
		: [ P.S( type ), P.L( child ), P.L( parent ) ] ) );

	// Textures (Video + Texture)
	const textureIds = data.textures.map( ( t ) => {

		if ( ! t.png ) return null;
		const videoId = id();
		const texId = id();
		objects.add( new Node( 'Video', [ P.L( videoId ), objName( t.name, 'Video' ), P.S( 'Clip' ) ], [
			new Node( 'Type', [ P.S( 'Clip' ) ] ),
			p70( [ [ P.S( 'Path' ), P.S( 'KString' ), P.S( 'XRefUrl' ), P.S( '' ), P.S( t.name ) ] ] ),
			new Node( 'UseMipMap', [ P.I( 0 ) ] ),
			new Node( 'Filename', [ P.S( t.name ) ] ),
			new Node( 'RelativeFilename', [ P.S( t.name ) ] ),
			new Node( 'Content', [ P.R( t.png ) ] ),
		] ) );
		objects.add( new Node( 'Texture', [ P.L( texId ), objName( t.name, 'Texture' ), P.S( '' ) ], [
			new Node( 'Type', [ P.S( 'TextureVideoClip' ) ] ),
			new Node( 'Version', [ P.I( 202 ) ] ),
			new Node( 'TextureName', [ objName( t.name, 'Texture' ) ] ),
			p70( [ pInt( 'UseMaterial', 'bool', 1 ) ] ),
			new Node( 'Media', [ objName( t.name, 'Video' ) ] ),
			new Node( 'FileName', [ P.S( t.name ) ] ),
			new Node( 'RelativeFilename', [ P.S( t.name ) ] ),
			new Node( 'ModelUVTranslation', [ P.D( 0 ), P.D( 0 ) ] ),
			new Node( 'ModelUVScaling', [ P.D( 1 ), P.D( 1 ) ] ),
			new Node( 'Texture_Alpha_Source', [ P.S( t.hasAlpha ? 'Alpha_Black' : 'None' ) ] ),
			new Node( 'Cropping', [ P.I( 0 ), P.I( 0 ), P.I( 0 ), P.I( 0 ) ] ),
		] ) );
		C( 'OO', videoId, texId );
		return texId;

	} );

	// Matériaux (Phong, le modèle que tous les logiciels lisent)
	const materialIds = data.materials.map( ( m ) => {

		const matId = id();
		objects.add( new Node( 'Material', [ P.L( matId ), objName( m.name, 'Material' ), P.S( '' ) ], [
			new Node( 'Version', [ P.I( 102 ) ] ),
			new Node( 'ShadingModel', [ P.S( m.unlit ? 'lambert' : 'phong' ) ] ),
			new Node( 'MultiLayer', [ P.I( 0 ) ] ),
			p70( [
				pVec( 'DiffuseColor', 'Color', m.color ),
				pNum( 'DiffuseFactor', 'double', 1 ),
				pVec( 'EmissiveColor', 'Color', m.emissive ),
				pNum( 'EmissiveFactor', 'double', 1 ),
				pVec( 'AmbientColor', 'Color', [ 0, 0, 0 ] ),
				pVec( 'SpecularColor', 'Color', m.specular ),
				pNum( 'SpecularFactor', 'double', 1 ),
				pNum( 'Shininess', 'double', m.shininess ),
				pNum( 'ShininessExponent', 'double', m.shininess ),
				pVec( 'TransparentColor', 'Color', [ 1, 1, 1 ] ),
				pNum( 'TransparencyFactor', 'double', 1 - m.opacity ),
				pNum( 'Opacity', 'double', m.opacity ),
				// lus par Blender comme « Metallic » / rugosité du Principled BSDF
				pNum( 'ReflectionFactor', 'double', m.metalness ),
				pVec( 'ReflectionColor', 'Color', m.color ),
				pVec( 'Diffuse', 'Vector3D', m.color ),
				pVec( 'Emissive', 'Vector3D', m.emissive ),
				pVec( 'Specular', 'Vector3D', m.specular ),
			] ),
		] ) );
		const link = ( texIndex, prop ) => {

			if ( texIndex >= 0 && textureIds[ texIndex ] ) C( 'OP', textureIds[ texIndex ], matId, prop );

		};

		link( m.map, 'DiffuseColor' );
		link( m.normalMap, 'NormalMap' );
		link( m.emissiveMap, 'EmissiveColor' );
		link( m.alphaMap, 'TransparentColor' );
		return matId;

	} );

	// Squelette : Model « LimbNode » + NodeAttribute
	const boneIds = [];
	const extra = { NodeAttribute: 0, Deformer: 0, Pose: 0, Geometry: 0, Model: 0, AnimationStack: 0, AnimationLayer: 0, AnimationCurveNode: 0, AnimationCurve: 0 };
	if ( rig ) rig.bones.forEach( ( b, i ) => {

		const modelId = id();
		const attrId = id();
		boneIds.push( modelId );
		objects.add( new Node( 'NodeAttribute', [ P.L( attrId ), objName( b.name, 'NodeAttribute' ), P.S( 'LimbNode' ) ], [
			p70( [ pNum( 'Size', 'double', 1 ) ] ),
			new Node( 'TypeFlags', [ P.S( 'Skeleton' ) ] ),
		] ) );
		objects.add( new Node( 'Model', [ P.L( modelId ), objName( b.name, 'Model' ), P.S( 'LimbNode' ) ], [
			new Node( 'Version', [ P.I( 232 ) ] ),
			p70( [
				pVec( 'Lcl Translation', 'Lcl Translation', b.t ),
				pVec( 'Lcl Rotation', 'Lcl Rotation', b.r ),
				pVec( 'Lcl Scaling', 'Lcl Scaling', [ 1, 1, 1 ] ),
				pInt( 'DefaultAttributeIndex', 'int', 0 ),
				pInt( 'InheritType', 'enum', 1 ),
			] ),
			new Node( 'Shading', [ P.C( true ) ] ),
			new Node( 'Culling', [ P.S( 'CullingOff' ) ] ),
		] ) );
		C( 'OO', attrId, modelId );
		C( 'OO', modelId, b.parent >= 0 ? boneIds[ b.parent ] : 0 );
		extra.NodeAttribute ++;
		extra.Model ++;
		void i;

	} );

	const meshModelIds = [];

	// Maillages : Geometry + Model
	for ( const [ meshIndex, mesh ] of data.meshes.entries() ) {

		const geoId = id();
		const modelId = id();
		const n = mesh.positions.length / 3;

		// matériaux propres à ce modèle, dans l'ordre de connexion
		const local = mesh.groups.map( ( g ) => g.material );
		const polyIndex = [];
		const polyMat = [];
		const normals = [];
		mesh.groups.forEach( ( g, li ) => {

			for ( let i = 0; i < g.indices.length; i += 3 ) {

				const a = g.indices[ i ];
				const b = g.indices[ i + 1 ];
				const c = g.indices[ i + 2 ];
				polyIndex.push( a, b, ~ c );
				polyMat.push( li );
				for ( const k of [ a, b, c ] ) normals.push( mesh.normals[ k * 3 ], mesh.normals[ k * 3 + 1 ], mesh.normals[ k * 3 + 2 ] );

			}

		} );

		const layer = new Node( 'Layer', [ P.I( 0 ) ], [ new Node( 'Version', [ P.I( 100 ) ] ) ] );
		const layerRef = ( type ) => layer.add( new Node( 'LayerElement', [], [ new Node( 'Type', [ P.S( type ) ] ), new Node( 'TypedIndex', [ P.I( 0 ) ] ) ] ) );

		const geo = new Node( 'Geometry', [ P.L( geoId ), objName( mesh.name, 'Geometry' ), P.S( 'Mesh' ) ], [
			p70( [] ),
			new Node( 'GeometryVersion', [ P.I( 124 ) ] ),
			new Node( 'Vertices', [ P.d( mesh.positions ) ] ),
			new Node( 'PolygonVertexIndex', [ P.i( polyIndex ) ] ),
			new Node( 'LayerElementNormal', [ P.I( 0 ) ], [
				new Node( 'Version', [ P.I( 101 ) ] ),
				new Node( 'Name', [ P.S( '' ) ] ),
				new Node( 'MappingInformationType', [ P.S( 'ByPolygonVertex' ) ] ),
				new Node( 'ReferenceInformationType', [ P.S( 'Direct' ) ] ),
				new Node( 'Normals', [ P.d( normals ) ] ),
			] ),
		] );
		layerRef( 'LayerElementNormal' );

		if ( mesh.colors ) {

			const colors = new Float64Array( n * 4 );
			for ( let i = 0; i < n; i ++ ) {

				colors[ i * 4 ] = mesh.colors[ i * 3 ];
				colors[ i * 4 + 1 ] = mesh.colors[ i * 3 + 1 ];
				colors[ i * 4 + 2 ] = mesh.colors[ i * 3 + 2 ];
				colors[ i * 4 + 3 ] = 1;

			}

			geo.add( new Node( 'LayerElementColor', [ P.I( 0 ) ], [
				new Node( 'Version', [ P.I( 101 ) ] ),
				new Node( 'Name', [ P.S( 'Col' ) ] ),
				new Node( 'MappingInformationType', [ P.S( 'ByPolygonVertex' ) ] ),
				new Node( 'ReferenceInformationType', [ P.S( 'IndexToDirect' ) ] ),
				new Node( 'Colors', [ P.d( colors ) ] ),
				new Node( 'ColorIndex', [ P.i( polyIndex.map( ( k ) => k < 0 ? ~ k : k ) ) ] ),
			] ) );
			layerRef( 'LayerElementColor' );

		}

		if ( mesh.uvs ) {

			geo.add( new Node( 'LayerElementUV', [ P.I( 0 ) ], [
				new Node( 'Version', [ P.I( 101 ) ] ),
				new Node( 'Name', [ P.S( 'UVMap' ) ] ),
				new Node( 'MappingInformationType', [ P.S( 'ByPolygonVertex' ) ] ),
				new Node( 'ReferenceInformationType', [ P.S( 'IndexToDirect' ) ] ),
				new Node( 'UV', [ P.d( mesh.uvs ) ] ),
				new Node( 'UVIndex', [ P.i( polyIndex.map( ( k ) => k < 0 ? ~ k : k ) ) ] ),
			] ) );
			layerRef( 'LayerElementUV' );

		}

		geo.add( new Node( 'LayerElementMaterial', [ P.I( 0 ) ], [
			new Node( 'Version', [ P.I( 101 ) ] ),
			new Node( 'Name', [ P.S( '' ) ] ),
			new Node( 'MappingInformationType', [ P.S( local.length > 1 ? 'ByPolygon' : 'AllSame' ) ] ),
			new Node( 'ReferenceInformationType', [ P.S( 'IndexToDirect' ) ] ),
			new Node( 'Materials', [ P.i( local.length > 1 ? polyMat : [ 0 ] ) ] ),
		] ) );
		layerRef( 'LayerElementMaterial' );
		geo.add( layer );
		objects.add( geo );

		objects.add( new Node( 'Model', [ P.L( modelId ), objName( mesh.name, 'Model' ), P.S( 'Mesh' ) ], [
			new Node( 'Version', [ P.I( 232 ) ] ),
			p70( [
				pVec( 'Lcl Translation', 'Lcl Translation', [ 0, 0, 0 ] ),
				pVec( 'Lcl Rotation', 'Lcl Rotation', [ 0, 0, 0 ] ),
				pVec( 'Lcl Scaling', 'Lcl Scaling', [ 1, 1, 1 ] ),
				pInt( 'DefaultAttributeIndex', 'int', 0 ),
			] ),
			new Node( 'Shading', [ P.C( true ) ] ),
			new Node( 'Culling', [ P.S( data.materials[ local[ 0 ] ]?.doubleSided ? 'CullingOff' : 'CullingOnCCW' ) ] ),
		] ) );

		C( 'OO', modelId, 0 );
		C( 'OO', geoId, modelId );
		local.forEach( ( mi ) => C( 'OO', materialIds[ mi ], modelId ) );
		meshModelIds.push( modelId );

		if ( rig && rig.skins[ meshIndex ] ) addSkin( rig, rig.skins[ meshIndex ], geoId, n );
		if ( rig && rig.shapes && rig.shapes[ meshIndex ] ) addShapes( rig.shapes[ meshIndex ], geoId, mesh.name );

	}

	function addSkin( rig, skin, geoId, n ) {

		const skinId = id();
		objects.add( new Node( 'Deformer', [ P.L( skinId ), objName( '', 'Deformer' ), P.S( 'Skin' ) ], [
			new Node( 'Version', [ P.I( 101 ) ] ),
			new Node( 'Link_DeformAcuracy', [ P.D( 50 ) ] ),
		] ) );
		C( 'OO', skinId, geoId );
		extra.Deformer ++;

		const per = rig.bones.map( () => ( { idx: [], w: [] } ) );
		for ( let v = 0; v < n; v ++ ) for ( let k = 0; k < 4; k ++ ) {

			const w = skin.skinWeight[ v * 4 + k ];
			if ( w > 1e-5 ) {

				per[ skin.skinIndex[ v * 4 + k ] ].idx.push( v );
				per[ skin.skinIndex[ v * 4 + k ] ].w.push( w );

			}

		}

		rig.bones.forEach( ( b, bi ) => {

			// un cluster par os (même vide) : les logiciels retrouvent ainsi tout le squelette
			const clusterId = id();
			objects.add( new Node( 'Deformer', [ P.L( clusterId ), objName( b.name, 'SubDeformer' ), P.S( 'Cluster' ) ], [
				new Node( 'Version', [ P.I( 100 ) ] ),
				new Node( 'UserData', [ P.S( '' ), P.S( '' ) ] ),
				new Node( 'Indexes', [ P.i( per[ bi ].idx ) ] ),
				new Node( 'Weights', [ P.d( per[ bi ].w ) ] ),
				new Node( 'Transform', [ P.d( b.inverseWorld ) ] ),
				new Node( 'TransformLink', [ P.d( b.world ) ] ),
			] ) );
			C( 'OO', clusterId, skinId );
			C( 'OO', boneIds[ bi ], clusterId );
			extra.Deformer ++;

		} );

	}

	function addShapes( shapes, geoId, meshName ) {

		const bsId = id();
		objects.add( new Node( 'Deformer', [ P.L( bsId ), objName( meshName, 'Deformer' ), P.S( 'BlendShape' ) ], [
			new Node( 'Version', [ P.I( 100 ) ] ),
		] ) );
		C( 'OO', bsId, geoId );
		extra.Deformer ++;
		shapes.names.forEach( ( name, k ) => {

			const d = shapes.deltas[ k ];
			const idx = [];
			const verts = [];
			for ( let v = 0; v < d.length / 3; v ++ ) {

				if ( d[ v * 3 ] || d[ v * 3 + 1 ] || d[ v * 3 + 2 ] ) {

					idx.push( v );
					verts.push( d[ v * 3 ], d[ v * 3 + 1 ], d[ v * 3 + 2 ] );

				}

			}

			if ( ! idx.length ) {

				idx.push( 0 );
				verts.push( 0, 0, 0 );

			}

			const chId = id();
			const shapeId = id();
			objects.add( new Node( 'Deformer', [ P.L( chId ), objName( name, 'SubDeformer' ), P.S( 'BlendShapeChannel' ) ], [
				new Node( 'Version', [ P.I( 100 ) ] ),
				new Node( 'DeformPercent', [ P.D( 0 ) ] ),
				new Node( 'FullWeights', [ P.d( [ 100 ] ) ] ),
			] ) );
			objects.add( new Node( 'Geometry', [ P.L( shapeId ), objName( name, 'Geometry' ), P.S( 'Shape' ) ], [
				new Node( 'Version', [ P.I( 100 ) ] ),
				new Node( 'Indexes', [ P.i( idx ) ] ),
				new Node( 'Vertices', [ P.d( verts ) ] ),
				new Node( 'Normals', [ P.d( new Array( verts.length ).fill( 0 ) ) ] ),
			] ) );
			C( 'OO', shapeId, chId );
			C( 'OO', chId, bsId );
			extra.Deformer ++;
			extra.Geometry ++;

		} );

	}

	if ( rig ) {

		// Pose de liaison (bind pose) : matrices monde des os et des meshes
		const poseId = id();
		const identity = [ 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1 ];
		const nodes = [
			...meshModelIds.map( ( m ) => [ m, identity ] ),
			...rig.bones.map( ( b, i ) => [ boneIds[ i ], b.world ] ),
		];
		objects.add( new Node( 'Pose', [ P.L( poseId ), objName( 'BindPose', 'Pose' ), P.S( 'BindPose' ) ], [
			new Node( 'Type', [ P.S( 'BindPose' ) ] ),
			new Node( 'Version', [ P.I( 100 ) ] ),
			new Node( 'NbPoseNodes', [ P.I( nodes.length ) ] ),
			...nodes.map( ( [ nodeId, m ] ) => new Node( 'PoseNode', [], [
				new Node( 'Node', [ P.L( nodeId ) ] ),
				new Node( 'Matrix', [ P.d( m ) ] ),
			] ) ),
		] ) );
		extra.Pose ++;

		// Animations : une pile (AnimationStack) par clip
		const KTIME = 46186158000;
		for ( const anim of rig.animations || [] ) {

			const stackId = id();
			const layerId = id();
			const stop = Math.round( anim.duration * KTIME );
			objects.add( new Node( 'AnimationStack', [ P.L( stackId ), objName( anim.name, 'AnimStack' ), P.S( '' ) ], [
				p70( [
					[ P.S( 'LocalStop' ), P.S( 'KTime' ), P.S( 'Time' ), P.S( '' ), P.L( stop ) ],
					[ P.S( 'ReferenceStop' ), P.S( 'KTime' ), P.S( 'Time' ), P.S( '' ), P.L( stop ) ],
				] ),
			] ) );
			objects.add( new Node( 'AnimationLayer', [ P.L( layerId ), objName( 'BaseLayer', 'AnimLayer' ), P.S( '' ) ] ) );
			C( 'OO', layerId, stackId );
			extra.AnimationStack ++;
			extra.AnimationLayer ++;

			for ( const track of anim.tracks ) {

				const times = Array.from( track.times, ( t ) => Math.round( t * KTIME ) );
				for ( const [ kind, values, prop ] of [ [ 'R', track.rot, 'Lcl Rotation' ], [ 'T', track.pos, 'Lcl Translation' ] ] ) {

					if ( ! values ) continue;
					const cnId = id();
					const first = [ values[ 0 ], values[ 1 ], values[ 2 ] ];
					objects.add( new Node( 'AnimationCurveNode', [ P.L( cnId ), objName( kind, 'AnimCurveNode' ), P.S( '' ) ], [
						p70( [ 'X', 'Y', 'Z' ].map( ( a, k ) => [ P.S( 'd|' + a ), P.S( 'Number' ), P.S( '' ), P.S( 'A' ), P.D( first[ k ] ) ] ) ),
					] ) );
					C( 'OO', cnId, layerId );
					C( 'OP', cnId, boneIds[ track.bone ], prop );
					extra.AnimationCurveNode ++;
					[ 'X', 'Y', 'Z' ].forEach( ( a, k ) => {

						const curveId = id();
						const keys = Array.from( { length: times.length }, ( _, f ) => values[ f * 3 + k ] );
						objects.add( new Node( 'AnimationCurve', [ P.L( curveId ), objName( '', 'AnimCurve' ), P.S( '' ) ], [
							new Node( 'Default', [ P.D( keys[ 0 ] ) ] ),
							new Node( 'KeyVer', [ P.I( 4009 ) ] ),
							new Node( 'KeyTime', [ P.l( times ) ] ),
							new Node( 'KeyValueFloat', [ P.f( keys ) ] ),
							new Node( 'KeyAttrFlags', [ P.i( [ 24836 ] ) ] ), // interpolation linéaire
							new Node( 'KeyAttrDataFloat', [ P.f( [ 0, 0, 0, 0 ] ) ] ),
							new Node( 'KeyAttrRefCount', [ P.i( [ times.length ] ) ] ),
						] ) );
						C( 'OP', curveId, cnId, 'd|' + a );
						extra.AnimationCurve ++;

					} );

				}

			}

		}

	}

	const counts = { Model: data.meshes.length + extra.Model, Geometry: data.meshes.length + extra.Geometry, Material: data.materials.length, Texture: textureIds.filter( Boolean ).length, Video: textureIds.filter( Boolean ).length,
		NodeAttribute: extra.NodeAttribute, Deformer: extra.Deformer, Pose: extra.Pose,
		AnimationStack: extra.AnimationStack, AnimationLayer: extra.AnimationLayer, AnimationCurveNode: extra.AnimationCurveNode, AnimationCurve: extra.AnimationCurve };
	const definitions = new Node( 'Definitions', [], [
		new Node( 'Version', [ P.I( 100 ) ] ),
		new Node( 'Count', [ P.I( 1 + Object.values( counts ).reduce( ( a, b ) => a + b, 0 ) ) ] ),
		new Node( 'ObjectType', [ P.S( 'GlobalSettings' ) ], [ new Node( 'Count', [ P.I( 1 ) ] ) ] ),
		...Object.entries( counts ).filter( ( [ , c ] ) => c > 0 ).map( ( [ type, c ] ) => new Node( 'ObjectType', [ P.S( type ) ], [ new Node( 'Count', [ P.I( c ) ] ) ] ) ),
	] );

	const header = new Node( 'FBXHeaderExtension', [], [
		new Node( 'FBXHeaderVersion', [ P.I( 1003 ) ] ),
		new Node( 'FBXVersion', [ P.I( VERSION ) ] ),
		new Node( 'EncryptionType', [ P.I( 0 ) ] ),
		new Node( 'CreationTimeStamp', [], [
			new Node( 'Version', [ P.I( 1000 ) ] ),
			new Node( 'Year', [ P.I( 1970 ) ] ), new Node( 'Month', [ P.I( 1 ) ] ), new Node( 'Day', [ P.I( 1 ) ] ),
			new Node( 'Hour', [ P.I( 10 ) ] ), new Node( 'Minute', [ P.I( 0 ) ] ), new Node( 'Second', [ P.I( 0 ) ] ),
			new Node( 'Millisecond', [ P.I( 0 ) ] ),
		] ),
		new Node( 'Creator', [ P.S( 'AutoRig' ) ] ),
	] );

	const globalSettings = new Node( 'GlobalSettings', [], [
		new Node( 'Version', [ P.I( 1000 ) ] ),
		p70( [
			pInt( 'UpAxis', 'int', 1 ), pInt( 'UpAxisSign', 'int', 1 ),
			pInt( 'FrontAxis', 'int', 2 ), pInt( 'FrontAxisSign', 'int', 1 ),
			pInt( 'CoordAxis', 'int', 0 ), pInt( 'CoordAxisSign', 'int', 1 ),
			pInt( 'OriginalUpAxis', 'int', 1 ), pInt( 'OriginalUpAxisSign', 'int', 1 ),
			pNum( 'UnitScaleFactor', 'double', 100 ),
			pNum( 'OriginalUnitScaleFactor', 'double', 100 ),
			pVec( 'AmbientColor', 'ColorRGB', [ 0, 0, 0 ] ),
			pStr( 'DefaultCamera', 'Producer Perspective' ),
			pInt( 'TimeMode', 'enum', 6 ), // 30 i/s
		] ),
	] );

	const roots = [
		header,
		new Node( 'FileId', [ P.R( FILE_ID ) ] ),
		new Node( 'CreationTime', [ P.S( '1970-01-01 10:00:00:000' ) ] ),
		new Node( 'Creator', [ P.S( 'AutoRig' ) ] ),
		globalSettings,
		new Node( 'Documents', [], [ new Node( 'Count', [ P.I( 0 ) ] ) ] ),
		new Node( 'References' ),
		definitions,
		objects,
		connections,
	];

	return [ { name: `${ baseName }.fbx`, data: serialize( roots ) } ];

}
