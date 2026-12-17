import * as THREE from 'three';
import { Viewer } from './viewer.js';
import { FileSet } from './io/fileset.js';
import { loadFileSet } from './io/importers.js';
import { prepareModel, concatGeometry, createRig } from './rig/build.js';
import { MeshSampler } from './rig/sampler.js';
import { activeLandmarks, landmarkById, pointFromHits, mirrorPoint, guessLandmarks } from './rig/landmarks.js';
import { buildSkeleton, boneCount, LEVELS } from './rig/skeleton.js';
import { applyFaceWeights, buildBlendshapes } from './rig/face.js';
import { captureRest, resetPose, retargetClip, testClip, loadAnimationFile } from './rig/retarget.js';
import { exportFBX, exportGLB } from './export.js';
import { setupMocap } from './mocap/ui.js';

const $ = ( id ) => document.getElementById( id );
const viewer = new Viewer( $( 'view' ) );

const state = {
	source: null, // modèle importé (Three.js)
	fileSet: null,
	baseName: 'personnage',
	rotation: new THREE.Quaternion(),
	unitScale: 1,
	prepared: null,
	geometry: null,
	sampler: null,
	landmarks: {},
	active: null,
	rig: null,
	rigStale: false,
	anims: [], // { clip, source, sourceClip, label, loaded }
	job: 0,
};

const pickMaterial = new THREE.MeshBasicMaterial( { side: THREE.DoubleSide } );

const options = () => ( {
	level: document.querySelector( 'input[name="level"]:checked' ).value,
	face: document.querySelector( 'input[name="face"]:checked' ).value,
	quality: Number( $( 'quality' ).value ),
} );

// --- Import --------------------------------------------------------------------

$( 'file-input' ).addEventListener( 'change', async ( e ) => {

	if ( e.target.files.length ) await openFileSet( await FileSet.fromFileList( e.target.files ) );
	e.target.value = '';

} );
$( 'dir-input' ).addEventListener( 'change', async ( e ) => {

	if ( e.target.files.length ) await openFileSet( await FileSet.fromFileList( e.target.files ) );
	e.target.value = '';

} );
$( 'drop-hint' ).addEventListener( 'click', () => $( 'file-input' ).click() );

let dragDepth = 0;
window.addEventListener( 'dragenter', ( e ) => {

	e.preventDefault();
	dragDepth ++;
	$( 'drop-overlay' ).hidden = false;

} );
window.addEventListener( 'dragleave', () => {

	if ( -- dragDepth <= 0 ) {

		dragDepth = 0;
		$( 'drop-overlay' ).hidden = true;

	}

} );
window.addEventListener( 'dragover', ( e ) => e.preventDefault() );
window.addEventListener( 'drop', async ( e ) => {

	e.preventDefault();
	dragDepth = 0;
	$( 'drop-overlay' ).hidden = true;
	if ( ! e.dataTransfer ) return;
	const fileSet = await FileSet.fromDataTransfer( e.dataTransfer );
	// une animation déposée alors qu'un rig existe : on l'applique
	if ( state.rig && fileSet.files.length && fileSet.files.every( ( f ) => /\.(fbx|glb|gltf)$/i.test( f.name ) ) && await looksLikeAnimation( fileSet ) ) {

		await loadAnimations( fileSet.files.map( ( f ) => ( { name: f.name, data: f.data } ) ) );
		return;

	}

	await openFileSet( fileSet );

} );

async function looksLikeAnimation( fileSet ) {

	// FBX Mixamo « Without Skin » : pas de géométrie
	const f = fileSet.files[ 0 ];
	if ( ! /\.fbx$/i.test( f.name ) ) return false;
	const text = new TextDecoder( 'latin1' ).decode( f.data.subarray( 0, Math.min( f.data.length, 4_000_000 ) ) );
	return ! text.includes( 'Geometry' ) || window.confirm( 'Appliquer ce fichier comme animation sur le rig ?\n(Annuler = l\'ouvrir comme nouveau modèle)' );

}

async function openFileSet( fileSet ) {

	const job = ++ state.job;
	setBusy( true, 'Chargement…' );
	clearList( 'model-warnings' );
	try {

		const result = await loadFileSet( fileSet, { renderer: viewer.renderer } );
		if ( job !== state.job ) return;
		if ( state.fileSet ) state.fileSet.dispose();
		state.fileSet = fileSet;
		state.source = result.object;
		state.baseName = result.main.name.replace( /\.[^.]+$/, '' ) || 'personnage';
		state.rotation.identity();
		state.unitScale = guessUnitScale( result.object );
		$( 'model-name' ).textContent = result.main.path + ( fileSet.files.length > 1 ? `  (+${ fileSet.files.length - 1 } fichier(s))` : '' );
		$( 'drop-hint' ).hidden = true;
		$( 'orient-box' ).hidden = false;
		result.warnings.forEach( ( w ) => addItem( 'model-warnings', w ) );
		if ( state.unitScale !== 1 ) addItem( 'model-warnings', `Modèle très grand : unités converties (${ state.unitScale === 0.01 ? 'cm' : 'mm' } → m).` );
		prepare( true );
		autoOrient();

	} catch ( err ) {

		console.error( err );
		addItem( 'model-warnings', err.message || String( err ), 'error' );

	} finally {

		if ( job === state.job ) setBusy( false );

	}

}

/**
 * Redressement automatique : modèle couché (Z vers le haut) ou qui regarde
 * vers l'arrière (les pointes des pieds indiquent l'avant).
 */
function autoOrient() {

	const notes = [];
	let box = state.sampler.box;
	const sx = box.max.x - box.min.x, sy = box.max.y - box.min.y, sz = box.max.z - box.min.z;
	if ( sz > sy * 1.3 && sz > sx * 0.6 ) {

		state.rotation.premultiply( new THREE.Quaternion().setFromAxisAngle( new THREE.Vector3( 1, 0, 0 ), - Math.PI / 2 ) );
		prepare( true );
		notes.push( 'couché (Z vers le haut) → redressé' );
		box = state.sampler.box;

	}

	const h = state.sampler.height;
	let feet = 0, nf = 0, ankle = 0, na = 0;
	state.sampler.forBand( box.min.y, box.min.y + 0.035 * h, ( x, y, z ) => {

		feet += z;
		nf ++;

	} );
	state.sampler.forBand( box.min.y + 0.07 * h, box.min.y + 0.12 * h, ( x, y, z ) => {

		ankle += z;
		na ++;

	} );
	if ( nf > 10 && na > 10 && feet / nf - ankle / na < - 0.01 * h ) {

		state.rotation.premultiply( new THREE.Quaternion().setFromAxisAngle( new THREE.Vector3( 0, 1, 0 ), Math.PI ) );
		prepare( true );
		notes.push( 'regardait vers l\'arrière → retourné' );

	}

	if ( notes.length ) addItem( 'model-warnings', `Orientation corrigée automatiquement : ${ notes.join( ', ' ) }. Utilise les boutons ↻ si ce n'est pas bon.`, 'info' );

}

function guessUnitScale( object ) {

	const box = new THREE.Box3().setFromObject( object );
	const h = box.max.y - box.min.y;
	if ( h > 2000 ) return 0.001;
	if ( h > 20 ) return 0.01;
	return 1;

}

/** (Re)construit le mesh de travail après import ou changement d'orientation. */
function prepare( autoPlace = false ) {

	dropRig();
	const prepared = prepareModel( state.source, {
		rotation: new THREE.Euler().setFromQuaternion( state.rotation ),
		unitScale: state.unitScale,
	} );
	document.querySelectorAll( '#model-warnings .prep' ).forEach( ( li ) => li.remove() );
	prepared.warnings.forEach( ( w ) => addItem( 'model-warnings', w, 'prep' ) );
	state.prepared = prepared;
	state.geometry = concatGeometry( prepared.meshes );
	state.sampler = new MeshSampler( state.geometry.positions );
	// meshes de picking double face : le rayon doit voir la face d'ENTRÉE et
	// la face de SORTIE du membre pour placer le repère au milieu de l'épaisseur
	// (avec des matériaux simple face, Three.js ignore les faces arrière).
	state.pickMeshes = prepared.meshes.map( ( m ) => new THREE.Mesh( m.geometry, pickMaterial ) );
	state.pickMeshes.forEach( ( m ) => m.updateMatrixWorld( true ) );
	viewer.setModel( prepared.group, state.pickMeshes );
	viewer.frame( 'front' );
	applyWireframe();

	const tris = state.geometry.indices.length / 3;
	const h = state.sampler.height;
	$( 'model-stats' ).innerHTML = `<span><b>${ prepared.meshes.length }</b> mesh(es)</span><span><b>${ tris.toLocaleString( 'fr-FR' ) }</b> triangles</span><span>hauteur <b>${ h.toFixed( 2 ) }</b> m</span>`;

	state.landmarks = {};
	viewer.clearMarkers();
	if ( autoPlace ) autoPlace_();
	selectNext();
	renderMarkers();

}

for ( const btn of document.querySelectorAll( '[data-rot]' ) ) btn.addEventListener( 'click', () => {

	if ( ! state.source ) return;
	const axis = { x: new THREE.Vector3( 1, 0, 0 ), y: new THREE.Vector3( 0, 1, 0 ), z: new THREE.Vector3( 0, 0, 1 ) }[ btn.dataset.rot ];
	state.rotation.premultiply( new THREE.Quaternion().setFromAxisAngle( axis, Math.PI / 2 ) );
	prepare( true );

} );
$( 'orient-reset' ).addEventListener( 'click', () => {

	if ( ! state.source ) return;
	state.rotation.identity();
	prepare( true );

} );

for ( const btn of document.querySelectorAll( '[data-view]' ) ) btn.addEventListener( 'click', () => viewer.frame( btn.dataset.view ) );

// --- Options -------------------------------------------------------------------

function updateCount() {

	const o = options();
	$( 'bone-count' ).textContent = `${ boneCount( o.level, o.face ) } os — ${ LEVELS[ o.level ].label }${ o.face === 'blendshapes' ? ' + 24 blendshapes' : o.face === 'bones' ? ' + os du visage' : '' }`;

}

for ( const input of document.querySelectorAll( 'input[name="level"], input[name="face"], #quality' ) ) input.addEventListener( 'change', () => {

	updateCount();
	if ( state.rig ) markStale();
	if ( state.sampler ) {

		selectNext();
		renderMarkers();

	}

} );
updateCount();

// --- Repères ---------------------------------------------------------------------

function withFace() {

	return options().face !== 'none';

}

function renderMarkers() {

	const list = $( 'markers' );
	list.innerHTML = '';
	const lms = activeLandmarks( withFace() );
	for ( const lm of lms ) {

		const li = document.createElement( 'li' );
		const placed = !! state.landmarks[ lm.id ];
		li.className = ( placed ? 'placed ' : '' ) + ( state.active === lm.id ? 'active' : '' );
		const color = '#' + lm.color.toString( 16 ).padStart( 6, '0' );
		li.innerHTML = `<span class="dot" style="color:${ color }"></span><span>${ lm.label }${ lm.hint ? ` <span class="side-hint">(${ lm.hint })</span>` : '' }</span><span class="state">${ placed ? 'placé' : 'à placer' }</span>`;
		li.addEventListener( 'click', () => {

			state.active = lm.id;
			stopForEditing();
			renderMarkers();

		} );
		list.appendChild( li );

	}

	// marqueurs 3D
	for ( const lm of Object.values( landmarkById ) ) {

		const editing = ! state.rig || state.active || state.rigStale;
		const shown = editing && lms.includes( lm ) && state.landmarks[ lm.id ];
		viewer.setMarker( lm.id, shown ? state.landmarks[ lm.id ] : null, lm.color, state.active === lm.id );

	}

	const missing = lms.filter( ( l ) => ! state.landmarks[ l.id ] );
	$( 'generate' ).disabled = ! state.prepared || missing.length > 0;
	$( 'generate' ).textContent = state.rig ? ( state.rigStale ? 'Regénérer le rig' : 'Rig à jour — regénérer' ) : 'Générer le rig';
	if ( state.prepared && state.active && ! state.landmarks[ state.active ] ) {

		const lm = landmarkById[ state.active ];
		showTip( `Clique sur : <b>${ lm.label }</b>${ lm.hint ? ` (${ lm.hint })` : '' }` );

	} else if ( state.prepared && missing.length ) {

		showTip( `Encore ${ missing.length } repère(s) à placer` );

	} else if ( state.prepared && ! state.rig ) {

		showTip( 'Tous les repères sont placés : clique sur « Générer le rig ». Tu peux encore les déplacer.' );

	} else {

		showTip( null );

	}

	$( 'view' ).classList.toggle( 'placing', !! state.active );

}

function selectNext() {

	const lms = activeLandmarks( withFace() );
	if ( state.active && lms.some( ( l ) => l.id === state.active ) && ! state.landmarks[ state.active ] ) return;
	const next = lms.find( ( l ) => ! state.landmarks[ l.id ] );
	state.active = next ? next.id : null;

}

viewer.addEventListener( 'pick', ( e ) => {

	if ( ! state.prepared ) return;
	if ( e.marker ) {

		state.active = e.marker;
		stopForEditing();
		renderMarkers();
		return;

	}

	if ( ! state.active || ! e.hits.length ) return;
	const lm = landmarkById[ state.active ];
	let p = pointFromHits( e.hits, e.ray, lm.depth );
	if ( ! p ) {

		// une seule surface touchée (mesh ouvert) : milieu de l'épaisseur locale
		p = e.hits[ 0 ].point.clone();
		const r = 0.015 * state.sampler.height;
		const range = state.sampler.depthRange( p.x, p.y, r, r );
		if ( range && Math.abs( e.ray.direction.z ) > 0.7 ) p.z = ( range[ 0 ] + range[ 1 ] ) / 2;

	}
	setLandmark( lm.id, p );
	if ( $( 'mirror' ).checked && lm.mirror ) setLandmark( lm.mirror, mirrorPoint( p, state.sampler.centerX ) );
	state.active = null;
	selectNext();
	if ( state.rig ) markStale();
	renderMarkers();

} );

function setLandmark( id, p ) {

	state.landmarks[ id ] = p;

}

function autoPlace_() {

	const g = guessLandmarks( state.sampler );
	Object.assign( state.landmarks, g );

}

$( 'auto-place' ).addEventListener( 'click', () => {

	if ( ! state.sampler ) return;
	autoPlace_();
	if ( state.rig ) markStale();
	selectNext();
	renderMarkers();

} );

$( 'clear-markers' ).addEventListener( 'click', () => {

	state.landmarks = {};
	state.active = null;
	selectNext();
	renderMarkers();

} );

/** Pendant l'édition des repères : pose de repos, animation en pause. */
function stopForEditing() {

	if ( ! state.rig ) return;
	viewer.play( null );
	resetPose( state.rig );
	$( 'play' ).textContent = '▶';
	viewer.dirty = true;

}

function markStale() {

	state.rigStale = true;
	renderMarkers();

}

// --- Génération du rig --------------------------------------------------------------

$( 'generate' ).addEventListener( 'click', () => generate().catch( ( err ) => {

	console.error( err );
	addItem( 'rig-warnings', err.message || String( err ), 'error' );
	$( 'step-test' ).hidden = false;
	progress( null );

} ) );

async function generate() {

	const o = options();
	const lm = state.landmarks;
	const { joints, faceFrame } = buildSkeleton( lm, state.sampler, { level: o.level, face: o.face } );

	// os du corps : skinning géodésique
	const deform = [];
	joints.forEach( ( j, i ) => {

		if ( j.deform && ! j.face ) deform.push( i );

	} );
	const segments = new Float32Array( deform.length * 6 );
	deform.forEach( ( ji, k ) => {

		segments.set( joints[ ji ].pos.toArray(), k * 6 );
		segments.set( joints[ ji ].tail.toArray(), k * 6 + 3 );

	} );

	$( 'generate' ).disabled = true;
	progress( 0, 'Préparation…' );
	const t0 = performance.now();
	const result = await runSkinWorker( {
		positions: state.geometry.positions.slice(),
		indices: state.geometry.indices.slice(),
		segments,
		resolution: o.quality,
	} );

	// découpe par mesh + indices d'os globaux
	const { offsets } = state.geometry;
	const meshes = state.prepared.meshes.map( ( m, mi ) => {

		const count = m.geometry.attributes.position.count;
		const skinIndex = new Uint16Array( count * 4 );
		const skinWeight = result.skinWeight.slice( offsets[ mi ] * 4, ( offsets[ mi ] + count ) * 4 );
		for ( let i = 0; i < count * 4; i ++ ) skinIndex[ i ] = deform[ result.skinIndex[ offsets[ mi ] * 4 + i ] ];
		return {
			positions: m.geometry.attributes.position.array,
			normals: m.geometry.attributes.normal ? m.geometry.attributes.normal.array : null,
			skinIndex,
			skinWeight,
		};

	} );

	let shapes = [];
	if ( faceFrame ) {

		progress( 0.97, 'Visage…' );
		applyFaceWeights( faceFrame, joints, meshes, { bones: o.face === 'bones' } );
		if ( o.face === 'blendshapes' ) shapes = buildBlendshapes( faceFrame, meshes );

	}

	dropRig();
	const rig = createRig( state.prepared, joints, meshes, shapes );
	rig.joints = joints;
	captureRest( rig );
	state.rig = rig;
	state.rigStale = false;
	viewer.setModel( rig.root, state.pickMeshes );
	viewer.showSkeleton( rig.bones );
	viewer.setSkeletonVisible( $( 'show-skeleton' ).checked );
	applyWireframe();

	const sec = ( ( performance.now() - t0 ) / 1000 ).toFixed( 1 );
	progress( null );
	clearList( 'rig-warnings' );
	const nShapes = shapes.filter( Boolean ).length;
	addItem( 'rig-warnings', `${ rig.bones.length } os, skinning calculé en ${ sec } s${ nShapes ? `, 24 blendshapes sur ${ nShapes } mesh(es)` : '' }.`, 'info' );
	if ( faceFrame && o.face === 'blendshapes' && ! nShapes ) addItem( 'rig-warnings', 'Aucun sommet trouvé autour des yeux / de la bouche : vérifie les repères du visage.' );

	// animations : test intégré + animations déjà chargées (re-ciblées)
	const reloaded = state.anims.filter( ( a ) => a.loaded );
	state.anims = [ { label: 'Test du rig (intégré)', clip: testClip( rig, rig.skinned.filter( ( m ) => m.morphTargetDictionary ) ) } ];
	for ( const a of reloaded ) {

		try {

			if ( a.recorded ) {

				// capture : mêmes noms d'os, nouveaux identifiants
				const tracks = a.clip.tracks.map( ( t ) => {

					const [ uuid, prop ] = t.name.split( '.' );
					const bone = rig.byName[ a.clip.userData.jointOf[ uuid ] ];
					if ( ! bone ) return null;
					const c = t.clone();
					c.name = `${ bone.uuid }.${ prop }`;
					return c;

				} ).filter( Boolean );
				const clip = new THREE.AnimationClip( a.clip.name, a.clip.duration, tracks );
				clip.userData = { jointOf: Object.fromEntries( rig.bones.map( ( b ) => [ b.uuid, b.userData.joint ] ) ) };
				a.clip = clip;

			} else {

				a.clip = retargetClip( a.source, a.sourceClip, rig, { inPlace: $( 'in-place' ).checked } );

			}

			state.anims.push( a );

		} catch ( err ) {

			addItem( 'rig-warnings', `${ a.label } : ${ err.message }` );

		}

	}

	fillAnimSelect( reloaded.length ? state.anims.length - 1 : 0 );
	fillWeightBones();
	fillShapeSliders();
	$( 'step-test' ).hidden = false;
	$( 'step-mocap' ).hidden = false;
	$( 'step-export' ).hidden = false;
	$( 'step-markers' ).classList.add( 'done' );
	state.active = null;
	renderMarkers();
	if ( $( 'show-weights' ).checked ) showWeights();

}

let worker = null;
function runSkinWorker( input ) {

	return new Promise( ( resolve, reject ) => {

		if ( ! worker ) worker = new Worker( new URL( './rig/skin.worker.js', import.meta.url ), { type: 'module' } );
		worker.onmessage = ( e ) => {

			const m = e.data;
			if ( m.type === 'progress' ) progress( m.p * 0.95, m.label );
			else if ( m.type === 'done' ) resolve( m );
			else if ( m.type === 'error' ) reject( new Error( m.message ) );

		};

		worker.onerror = ( e ) => {

			worker = null;
			reject( new Error( e.message || 'Erreur du calcul de skinning' ) );

		};

		worker.postMessage( input, [ input.positions.buffer, input.indices.buffer ] );

	} );

}

function dropRig() {

	if ( ! state.rig ) return;
	mocap.stop();
	$( 'step-mocap' ).hidden = true;
	hideWeights();
	viewer.play( null );
	viewer.showSkeleton( null );
	state.rig.skinned.forEach( ( m ) => m.geometry.dispose() );
	state.rig = null;
	if ( state.prepared ) viewer.setModel( state.prepared.group, state.pickMeshes );
	$( 'step-test' ).hidden = true;
	$( 'step-export' ).hidden = true;
	$( 'step-markers' ).classList.remove( 'done' );

}

// --- Animations -----------------------------------------------------------------

function fillAnimSelect( selected = 0 ) {

	const sel = $( 'anim-select' );
	sel.innerHTML = '';
	state.anims.forEach( ( a, i ) => {

		const opt = document.createElement( 'option' );
		opt.value = i;
		opt.textContent = a.label;
		sel.appendChild( opt );

	} );
	const none = document.createElement( 'option' );
	none.value = - 1;
	none.textContent = 'Pose de repos';
	sel.appendChild( none );
	sel.value = selected;
	playSelected();

}

function playSelected() {

	const i = Number( $( 'anim-select' ).value );
	resetPose( state.rig );
	for ( const m of state.rig.skinned ) if ( m.morphTargetInfluences ) m.morphTargetInfluences.fill( 0 );
	if ( i < 0 ) {

		viewer.play( null );
		$( 'play' ).textContent = '▶';
		viewer.dirty = true;
		return;

	}

	viewer.play( state.rig.root, state.anims[ i ].clip );
	$( 'play' ).textContent = '⏸';

}

$( 'anim-select' ).addEventListener( 'change', playSelected );
$( 'play' ).addEventListener( 'click', () => {

	if ( ! state.rig ) return;
	if ( ! viewer.mixer ) {

		if ( Number( $( 'anim-select' ).value ) < 0 ) $( 'anim-select' ).value = 0;
		playSelected();
		return;

	}

	viewer.playing = ! viewer.playing;
	$( 'play' ).textContent = viewer.playing ? '⏸' : '▶';

} );

$( 'anim-input' ).addEventListener( 'change', async ( e ) => {

	const files = await Promise.all( [ ...e.target.files ].map( async ( f ) => ( { name: f.name, data: new Uint8Array( await f.arrayBuffer() ) } ) ) );
	e.target.value = '';
	await loadAnimations( files );

} );

async function loadAnimations( files ) {

	if ( ! state.rig ) return;
	setBusy( true, 'Application de l\'animation…' );
	try {

		for ( const f of files ) {

			try {

				const buffer = f.data.buffer.slice( f.data.byteOffset, f.data.byteOffset + f.data.byteLength );
				const { object, clips } = await loadAnimationFile( f.name, buffer );
				for ( const c of clips ) {

					const clip = retargetClip( object, c, state.rig, { inPlace: $( 'in-place' ).checked } );
					state.anims.push( { label: c.name, clip, source: object, sourceClip: c, loaded: true } );

				}

			} catch ( err ) {

				console.error( err );
				addItem( 'rig-warnings', `${ f.name } : ${ err.message || err }`, 'error' );

			}

		}

		fillAnimSelect( state.anims.length - 1 );

	} finally {

		setBusy( false );

	}

}

$( 'in-place' ).addEventListener( 'change', () => {

	if ( ! state.rig ) return;
	for ( const a of state.anims ) if ( a.loaded && ! a.recorded ) a.clip = retargetClip( a.source, a.sourceClip, state.rig, { inPlace: $( 'in-place' ).checked } );
	playSelected();

} );

// --- Poids --------------------------------------------------------------------------

function fillWeightBones() {

	const sel = $( 'weight-bone' );
	const prev = sel.value;
	sel.innerHTML = '';
	const used = new Set();
	for ( const m of state.rig.skinned ) {

		const si = m.geometry.attributes.skinIndex.array;
		const sw = m.geometry.attributes.skinWeight.array;
		for ( let i = 0; i < si.length; i ++ ) if ( sw[ i ] > 0 ) used.add( si[ i ] );

	}

	state.rig.bones.forEach( ( b, i ) => {

		if ( ! used.has( i ) ) return;
		const opt = document.createElement( 'option' );
		opt.value = i;
		opt.textContent = b.userData.joint;
		sel.appendChild( opt );

	} );
	const def = state.rig.bones.findIndex( ( b ) => b.userData.joint === 'LeftArm' );
	sel.value = [ ...sel.options ].some( ( o ) => o.value === prev ) ? prev : def;

}

const weightMaterial = new THREE.MeshBasicMaterial( { vertexColors: true } );
function showWeights() {

	if ( ! state.rig ) return;
	const bone = Number( $( 'weight-bone' ).value );
	const c = new THREE.Color();
	for ( const m of state.rig.skinned ) {

		if ( ! m.userData.material ) m.userData.material = m.material;
		const si = m.geometry.attributes.skinIndex.array;
		const sw = m.geometry.attributes.skinWeight.array;
		const n = si.length / 4;
		const colors = new Float32Array( n * 3 );
		for ( let v = 0; v < n; v ++ ) {

			let w = 0;
			for ( let k = 0; k < 4; k ++ ) if ( si[ v * 4 + k ] === bone ) w += sw[ v * 4 + k ];
			heat( w, c ).toArray( colors, v * 3 );

		}

		m.geometry.setAttribute( 'color', new THREE.BufferAttribute( colors, 3 ) );
		m.material = weightMaterial;

	}

	viewer.dirty = true;

}

function hideWeights() {

	if ( ! state.rig ) return;
	for ( const m of state.rig.skinned ) {

		if ( m.userData.material ) {

			m.material = m.userData.material;
			delete m.userData.material;

		}

		if ( m.geometry.attributes.color && ! state.prepared.meshes.find( ( p ) => p.name === m.name )?.geometry.attributes.color ) m.geometry.deleteAttribute( 'color' );

	}

	viewer.dirty = true;

}

function heat( w, c ) {

	// bleu (0) → vert → jaune → rouge (1)
	const h = ( 1 - Math.min( 1, Math.max( 0, w ) ) ) * 0.66;
	return c.setHSL( h, 0.9, w > 0.001 ? 0.5 : 0.25 );

}

$( 'show-weights' ).addEventListener( 'change', () => ( $( 'show-weights' ).checked ? showWeights() : hideWeights() ) );
$( 'weight-bone' ).addEventListener( 'change', () => {

	$( 'show-weights' ).checked = true;
	showWeights();

} );

// --- Blendshapes ------------------------------------------------------------------------

function fillShapeSliders() {

	const box = $( 'shape-sliders' );
	box.innerHTML = '';
	const meshes = state.rig.skinned.filter( ( m ) => m.morphTargetDictionary );
	$( 'shapes-box' ).hidden = meshes.length === 0;
	if ( ! meshes.length ) return;
	for ( const name of Object.keys( meshes[ 0 ].morphTargetDictionary ) ) {

		const label = document.createElement( 'label' );
		label.innerHTML = `<span>${ name }</span><input type="range" min="0" max="1" step="0.01" value="0" />`;
		label.querySelector( 'input' ).addEventListener( 'input', ( e ) => {

			if ( viewer.mixer ) {

				// les curseurs prennent la main sur l'animation
				$( 'anim-select' ).value = - 1;
				viewer.play( null );
				resetPose( state.rig );
				$( 'play' ).textContent = '▶';

			}

			for ( const m of meshes ) m.morphTargetInfluences[ m.morphTargetDictionary[ name ] ] = Number( e.target.value );
			viewer.dirty = true;

		} );
		box.appendChild( label );

	}

}

// --- Export ----------------------------------------------------------------------------

$( 'export-fbx' ).addEventListener( 'click', () => doExport( 'fbx' ) );
$( 'export-glb' ).addEventListener( 'click', () => doExport( 'glb' ) );

async function doExport( kind ) {

	if ( ! state.rig ) return;
	setBusy( true, 'Export…' );
	const weights = $( 'show-weights' ).checked;
	hideWeights();
	const anim = Number( $( 'anim-select' ).value );
	viewer.play( null );
	try {

		const clips = $( 'export-anims' ).checked ? state.anims.filter( ( a ) => a.loaded ).map( ( a ) => a.clip ) : [];
		const file = kind === 'fbx' ? await exportFBX( state.rig, clips, state.baseName + '_rig' ) : await exportGLB( state.rig, clips, state.baseName + '_rig' );
		download( file );

	} catch ( err ) {

		console.error( err );
		addItem( 'rig-warnings', `Export ${ kind.toUpperCase() } : ${ err.message || err }`, 'error' );

	} finally {

		setBusy( false );
		if ( weights ) showWeights();
		$( 'anim-select' ).value = anim;
		playSelected();

	}

}

function download( file ) {

	const url = URL.createObjectURL( new Blob( [ file.data ], { type: 'application/octet-stream' } ) );
	const a = document.createElement( 'a' );
	a.href = url;
	a.download = file.name;
	document.body.appendChild( a );
	a.click();
	a.remove();
	setTimeout( () => URL.revokeObjectURL( url ), 10000 );

}

// --- Affichage ----------------------------------------------------------------------------

$( 'show-skeleton' ).addEventListener( 'change', () => viewer.setSkeletonVisible( $( 'show-skeleton' ).checked ) );
$( 'show-markers' ).addEventListener( 'change', () => viewer.setMarkersVisible( $( 'show-markers' ).checked ) );
$( 'wire' ).addEventListener( 'change', applyWireframe );

function applyWireframe() {

	const on = $( 'wire' ).checked;
	const root = state.rig ? state.rig.root : state.prepared && state.prepared.group;
	if ( ! root ) return;
	root.traverse( ( o ) => {

		if ( ! o.material ) return;
		( Array.isArray( o.material ) ? o.material : [ o.material ] ).forEach( ( m ) => {

			if ( 'wireframe' in m ) m.wireframe = on;

		} );

	} );
	viewer.dirty = true;

}

function showTip( html ) {

	$( 'tip' ).hidden = ! html;
	if ( html ) $( 'tip' ).innerHTML = html;

}

function progress( p, label = '' ) {

	const el = $( 'progress' );
	if ( p === null ) {

		el.hidden = true;
		$( 'generate' ).disabled = false;
		return;

	}

	el.hidden = false;
	el.querySelector( '.bar' ).style.width = `${ Math.round( p * 100 ) }%`;
	el.querySelector( 'span' ).textContent = label;

}

function setBusy( on, label ) {

	$( 'busy' ).hidden = ! on;
	if ( label ) $( 'busy' ).querySelector( 'span' ).textContent = label;

}

function addItem( id, text, cls = '' ) {

	const li = document.createElement( 'li' );
	li.textContent = text;
	if ( cls ) li.className = cls;
	$( id ).appendChild( li );

}

function clearList( id ) {

	$( id ).innerHTML = '';

}

// --- Capture de mouvement -----------------------------------------------------------------

const mocap = setupMocap( {
	$, state, viewer,
	pauseAnimations: () => {

		$( 'anim-select' ).value = - 1;
		viewer.play( null );
		$( 'play' ).textContent = '▶';

	},
	addClip: ( clip ) => {

		state.anims.push( { label: clip.name, clip, loaded: true, recorded: true } );
		const sel = $( 'anim-select' );
		const opt = document.createElement( 'option' );
		opt.value = state.anims.length - 1;
		opt.textContent = clip.name;
		sel.insertBefore( opt, sel.querySelector( 'option[value="-1"]' ) );

	},
} );

// accès pour les tests automatisés et le débogage
window.autorig = { state, viewer, mocap, generate, openFileSet, loadAnimations, exportFBX, exportGLB, renderMarkers, FileSet };
