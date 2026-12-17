/**
 * Repli universel : assimp compilé en WebAssembly (assimpjs) lit plus de
 * 40 formats (.x, .blend ancien, .ase, .ms3d, .off, .ifc, .dxf, .b3d…)
 * et les convertit en GLB que Three.js sait afficher.
 */
export const ASSIMP_EXTS = [
	'x', 'blend', 'ase', 'ms3d', 'off', 'ifc', 'dxf', 'b3d', 'smd', 'ac', 'ac3d', 'cob', 'scn',
	'md2', 'md3', 'md5mesh', 'mdl', 'hmp', 'irr', 'irrmesh', 'lxo', 'ogex', 'q3o', 'q3s',
	'raw', 'nff', 'enff', 'xgl', 'zgl', 'csm', 'ter', 'x3d', 'x3db', 'pk3', 'mesh', 'dae', 'fbx', 'obj',
];

let ajsPromise = null;

function loadAssimp() {

	if ( ajsPromise ) return ajsPromise;
	const base = new URL( './vendor/assimp/', document.baseURI ).href;
	ajsPromise = new Promise( ( resolve, reject ) => {

		const script = document.createElement( 'script' );
		script.src = base + 'assimpjs.js';
		script.onload = () => {

			window.assimpjs( { locateFile: ( f ) => base + f } ).then( resolve, reject );

		};

		script.onerror = () => reject( new Error( 'Impossible de charger assimpjs (public/vendor/assimp). As-tu lancé "npm install" ?' ) );
		document.head.appendChild( script );

	} );
	return ajsPromise;

}

export async function loadWithAssimp( fileSet, warnings ) {

	const ajs = await loadAssimp();
	const list = new ajs.FileList();
	for ( const f of fileSet.files ) list.AddFile( f.path, f.data );

	const result = ajs.ConvertFileList( list, 'glb2' );
	if ( ! result.IsSuccess() || result.FileCount() === 0 ) {

		throw new Error( 'assimp n\'a pas pu lire ce fichier (' + result.GetErrorCode() + ')' );

	}

	warnings.push( 'Format lu via assimp (WebAssembly) : vérifie le rendu, certains matériaux avancés peuvent être simplifiés.' );
	const content = result.GetFile( 0 ).GetContent();
	return content.slice().buffer;

}
