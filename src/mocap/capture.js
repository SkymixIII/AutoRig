import * as THREE from 'three';
import { PointFilter } from './filter.js';
import { MP, bodyFrames } from './solver.js';

/**
 * Capture de mouvement à la webcam (MediaPipe Pose + Hands, en local, hors
 * ligne). Une 2e caméra placée sur le côté améliore la profondeur : les points
 * des deux vues sont fusionnés, chaque caméra étant jugée fiable dans son plan
 * image et peu fiable dans l'axe où elle regarde.
 */

let visionPromise = null;
function loadVision() {

	if ( ! visionPromise ) visionPromise = import( '@mediapipe/tasks-vision' ).then( async ( mod ) => {

		const base = new URL( './vendor/mediapipe/', document.baseURI ).href;
		const fileset = await mod.FilesetResolver.forVisionTasks( base + 'wasm' );
		return { mod, fileset, base };

	} );
	return visionPromise;

}

async function createLandmarker( kind, delegate ) {

	const { mod, fileset, base } = await loadVision();
	const common = { runningMode: 'VIDEO' };
	const make = ( d ) => kind === 'pose'
		? mod.PoseLandmarker.createFromOptions( fileset, { ...common, numPoses: 1, baseOptions: { modelAssetPath: base + 'pose_landmarker_full.task', delegate: d } } )
		: mod.HandLandmarker.createFromOptions( fileset, { ...common, numHands: 2, baseOptions: { modelAssetPath: base + 'hand_landmarker.task', delegate: d } } );
	try {

		return await make( delegate );

	} catch ( e ) {

		if ( delegate === 'GPU' ) return make( 'CPU' );
		throw e;

	}

}

export async function listCameras() {

	// les noms des caméras ne sont visibles qu'après une autorisation
	let devices = await navigator.mediaDevices.enumerateDevices();
	if ( devices.some( ( d ) => d.kind === 'videoinput' && ! d.label ) ) {

		const s = await navigator.mediaDevices.getUserMedia( { video: true } );
		s.getTracks().forEach( ( t ) => t.stop() );
		devices = await navigator.mediaDevices.enumerateDevices();

	}

	return devices.filter( ( d ) => d.kind === 'videoinput' );

}

/** Conversion MediaPipe (x droite image, y bas, z vers la caméra < 0) → repère perso. */
const toRig = ( l ) => ( { x: l.x, y: - l.y, z: - l.z, v: l.visibility ?? 1 } );

class CameraView {

	constructor( deviceId, index ) {

		this.deviceId = deviceId;
		this.index = index;
		this.video = document.createElement( 'video' );
		this.video.playsInline = true;
		this.video.muted = true;
		this.yaw = 0; // rotation (autour de Y) qui ramène cette vue dans celle de la caméra 1
		this.last = null; // dernier résultat { world, image, t }
		this.lastTime = - 1;

	}

	async start( delegate ) {

		this.stream = await navigator.mediaDevices.getUserMedia( {
			video: { deviceId: this.deviceId ? { exact: this.deviceId } : undefined, width: { ideal: 1280 }, height: { ideal: 720 } },
		} );
		this.video.srcObject = this.stream;
		await this.video.play();
		this.pose = await createLandmarker( 'pose', delegate );

	}

	stop() {

		if ( this.stream ) this.stream.getTracks().forEach( ( t ) => t.stop() );
		if ( this.pose ) this.pose.close();
		if ( this.hands ) this.hands.close();

	}

	detect( now ) {

		const v = this.video;
		if ( v.readyState < 2 || v.currentTime === this.lastTime ) return false;
		this.lastTime = v.currentTime;
		const r = this.pose.detectForVideo( v, now );
		if ( ! r.worldLandmarks || ! r.worldLandmarks.length ) {

			this.last = null;
			return true;

		}

		const q = new THREE.Quaternion().setFromAxisAngle( new THREE.Vector3( 0, 1, 0 ), this.yaw );
		const world = r.worldLandmarks[ 0 ].map( ( l ) => {

			const p = toRig( l );
			const w = new THREE.Vector3( p.x, p.y, p.z ).applyQuaternion( q );
			return { x: w.x, y: w.y, z: w.z, v: p.v };

		} );
		this.last = { world, image: r.landmarks[ 0 ], t: now };
		return true;

	}

	/** Axe de visée de la caméra dans le repère de la caméra 1. */
	axis() {

		return new THREE.Vector3( 0, 0, 1 ).applyAxisAngle( new THREE.Vector3( 0, 1, 0 ), this.yaw );

	}

}

export class MocapSession extends EventTarget {

	constructor() {

		super();
		this.cameras = [];
		this.filter = new PointFilter( 33, { minCutoff: 1.5, beta: 0.4 } );
		this.handFilters = { Left: new PointFilter( 21, { minCutoff: 2, beta: 0.5 } ), Right: new PointFilter( 21, { minCutoff: 2, beta: 0.5 } ) };
		this.calib = { head: new THREE.Quaternion().setFromAxisAngle( new THREE.Vector3( 1, 0, 0 ), 0.3 ) };
		this.standing = null; // { hipHeight, x0, scale }
		this.withHands = false;
		this.running = false;

	}

	/** Démarre une ou plusieurs caméras (la première = caméra de face). */
	async start( deviceIds, { hands = false, delegate = 'GPU' } = {} ) {

		this.stop();
		this.withHands = hands;
		this.failed = [];
		const cams = deviceIds.map( ( id, i ) => new CameraView( id, i ) );
		this.cameras = [];
		for ( const c of cams ) {

			try {

				await c.start( delegate );
				this.cameras.push( c );

			} catch ( e ) {

				// une caméra secondaire indisponible (iPhone qui se déconnecte…) n'empêche pas le reste
				c.stop();
				if ( c.index === 0 ) throw e;
				this.failed.push( e.message || String( e ) );

			}

		}
		if ( hands ) this.cameras[ 0 ].hands = await createLandmarker( 'hands', delegate );
		this.filter.reset();
		this.running = true;
		const loop = () => {

			if ( ! this.running ) return;
			this.step();
			this.raf = requestAnimationFrame( loop );

		};

		loop();

	}

	stop() {

		this.running = false;
		cancelAnimationFrame( this.raf );
		this.cameras.forEach( ( c ) => c.stop() );
		this.cameras = [];

	}

	step() {

		const now = performance.now();
		let fresh = false;
		for ( const c of this.cameras ) fresh = c.detect( now ) || fresh;
		if ( ! fresh ) return;

		const main = this.cameras[ 0 ];
		const views = this.cameras.filter( ( c ) => c.last && now - c.last.t < 300 );
		if ( ! views.length || ! main.last ) {

			this.dispatchEvent( Object.assign( new Event( 'frame' ), { pose: null } ) );
			return;

		}

		const fused = this.filter.apply( fuse( views ), now / 1000 );

		// mains (caméra principale) : associées aux poignets par proximité dans l'image
		const hands = { Left: null, Right: null };
		if ( main.hands ) {

			const r = main.hands.detectForVideo( main.video, now );
			const img = main.last.image;
			( r.worldLandmarks || [] ).forEach( ( world, k ) => {

				const w = r.landmarks[ k ][ 0 ];
				const dL = Math.hypot( w.x - img[ MP.wrL ].x, w.y - img[ MP.wrL ].y );
				const dR = Math.hypot( w.x - img[ MP.wrR ].x, w.y - img[ MP.wrR ].y );
				const side = dL < dR ? 'Left' : 'Right';
				if ( Math.min( dL, dR ) > 0.12 ) return;
				hands[ side ] = this.handFilters[ side ].apply( world.map( toRig ), now / 1000 );

			} );
			this.lastHands = r;

		}

		this.dispatchEvent( Object.assign( new Event( 'frame' ), { pose: fused, hands, root: this.rootMotion( fused, main.last.image ), time: now } ) );

	}

	/** Hauteur des hanches et déplacement latéral (relatifs à la calibration). */
	rootMotion( P, image ) {

		const feet = [ MP.ankleL, MP.ankleR, MP.heelL, MP.heelR, MP.footL, MP.footR ].map( ( i ) => P[ i ] ).filter( ( p ) => p && p.v > 0.5 );
		if ( feet.length < 2 ) return null;
		const hipY = ( P[ MP.hipL ].y + P[ MP.hipR ].y ) / 2;
		const hipHeight = hipY - Math.min( ...feet.map( ( p ) => p.y ) );
		const hipX = ( image[ MP.hipL ].x + image[ MP.hipR ].x ) / 2;
		// mètres par unité d'image (normalisée en largeur), via la longueur hanches → chevilles
		const legImg = Math.abs( ( image[ MP.ankleL ].y + image[ MP.ankleR ].y ) / 2 - ( image[ MP.hipL ].y + image[ MP.hipR ].y ) / 2 );
		const v = this.cameras[ 0 ].video;
		const aspect = v.videoWidth / Math.max( 1, v.videoHeight );
		const mPerX = legImg > 0.05 ? hipHeight / legImg * aspect : 0;
		return { hipHeight, hipX, mPerX };

	}

	/**
	 * Calibration : la personne se tient droite face à la caméra 1 (T-pose ou
	 * bras le long du corps). Mémorise la pose neutre, la hauteur des hanches,
	 * et oriente la 2e caméra par rapport à la 1re.
	 */
	async calibrate( duration = 2000 ) {

		const samples = [];
		const pairs = this.cameras.map( () => [] ); // pour chaque caméra : [points cam 1, points cam k]
		const t0 = performance.now();
		await new Promise( ( resolve ) => {

			const on = ( e ) => {

				if ( e.pose ) samples.push( e );
				const ref = this.cameras[ 0 ].last;
				this.cameras.forEach( ( c, k ) => {

					if ( k > 0 && ref && c.last ) pairs[ k ].push( [ ref.world, c.last.world ] );

				} );
				if ( performance.now() - t0 > duration ) {

					this.removeEventListener( 'frame', on );
					resolve();

				}

			};

			this.addEventListener( 'frame', on );

		} );

		if ( ! samples.length ) throw new Error( 'Personne n\'a été détecté pendant la calibration.' );

		// autres caméras : angle de lacet qui aligne leurs points sur ceux de la caméra de face
		const angles = [];
		this.cameras.forEach( ( cam, k ) => {

			if ( k === 0 ) return;
			let s = 0, c = 0;
			for ( const [ a, b ] of pairs[ k ] ) for ( let i = 11; i < 33; i ++ ) {

				if ( a[ i ].v < 0.5 || b[ i ].v < 0.5 ) continue;
				// b est déjà tourné de l'ancien lacet : on cherche la correction
				s += b[ i ].z * a[ i ].x - b[ i ].x * a[ i ].z;
				c += b[ i ].x * a[ i ].x + b[ i ].z * a[ i ].z;

			}

			if ( s || c ) cam.yaw += Math.atan2( s, c );
			angles.push( Math.round( THREE.MathUtils.radToDeg( cam.yaw ) ) );

		} );

		const last = samples.slice( - Math.max( 1, Math.floor( samples.length / 2 ) ) );
		const avg = ( key ) => {

			const qs = last.map( ( e ) => bodyFrames( e.pose )[ key ] ).filter( Boolean );
			if ( ! qs.length ) return null;
			const q = qs[ 0 ].clone();
			qs.slice( 1 ).forEach( ( x, i ) => q.slerp( x, 1 / ( i + 2 ) ) );
			return q;

		};

		this.calib = { hips: avg( 'hips' ), chest: avg( 'chest' ), head: avg( 'head' ) || this.calib.head };
		const roots = last.map( ( e ) => e.root ).filter( Boolean );
		this.standing = roots.length ? {
			hipHeight: roots.reduce( ( a, r ) => a + r.hipHeight, 0 ) / roots.length,
			x0: roots.reduce( ( a, r ) => a + r.hipX, 0 ) / roots.length,
		} : null;
		this.filter.reset();
		return { frames: samples.length, cameras: this.cameras.length, angles };

	}

}

/** Fusion des vues : moyenne pondérée anisotrope (fiable dans le plan image). */
export function fuse( views ) {

	if ( views.length === 1 ) return views[ 0 ].last.world;
	const out = [];
	const A = new THREE.Matrix3();
	const W = new THREE.Matrix3();
	const b = new THREE.Vector3();
	for ( let i = 0; i < 33; i ++ ) {

		A.set( 0, 0, 0, 0, 0, 0, 0, 0, 0 );
		b.set( 0, 0, 0 );
		let vis = 0;
		for ( const c of views ) {

			const p = c.last.world[ i ];
			const w = Math.max( 0.05, p.v );
			const a = c.axis();
			// W = w · (I − 0.8 a aᵀ)
			W.set(
				1 - 0.8 * a.x * a.x, - 0.8 * a.x * a.y, - 0.8 * a.x * a.z,
				- 0.8 * a.y * a.x, 1 - 0.8 * a.y * a.y, - 0.8 * a.y * a.z,
				- 0.8 * a.z * a.x, - 0.8 * a.z * a.y, 1 - 0.8 * a.z * a.z,
			).multiplyScalar( w );
			for ( let k = 0; k < 9; k ++ ) A.elements[ k ] += W.elements[ k ];
			b.add( new THREE.Vector3( p.x, p.y, p.z ).applyMatrix3( W ) );
			vis = Math.max( vis, p.v );

		}

		const r = b.applyMatrix3( A.clone().invert() );
		out.push( { x: r.x, y: r.y, z: r.z, v: vis } );

	}

	return out;

}
