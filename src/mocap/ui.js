import * as THREE from 'three';
import { MocapSession, listCameras } from './capture.js';
import { prepareSolver, solvePose, MP } from './solver.js';
import { resetPose } from '../rig/retarget.js';

/**
 * Interface de la capture de mouvement : choix des caméras, aperçu vidéo avec
 * les points détectés, pilotage du rig en direct, calibration, enregistrement.
 *
 * ctx = { $, state, viewer, addClip( clip ), pauseAnimations(), status( text ) }
 */
export function setupMocap( ctx ) {

	const { $, state, viewer } = ctx;
	const session = new MocapSession();
	let solver = null;
	let recording = null; // { t0, times: [], quats: Map(bone → []), hips: [] }
	let count = 0;
	let depthSpread = 0;
	const status = ( t ) => {

		$( 'mocap-status' ).textContent = t;

	};

	async function fillCameras() {

		const list = $( 'cam-list' );
		try {

			const cams = await listCameras();
			const checked = new Set( [ ...list.querySelectorAll( 'input[type=checkbox]:checked' ) ].map( ( i ) => i.value ) );
			const main = list.querySelector( 'input[type=radio]:checked' )?.value;
			list.innerHTML = '';
			if ( ! cams.length ) {

				list.innerHTML = '<li class="hint">Aucune caméra détectée.</li>';
				return;

			}

			cams.forEach( ( c, i ) => {

				const li = document.createElement( 'li' );
				const label = c.label || `Caméra ${ i + 1 }`;
				const on = checked.size ? checked.has( c.deviceId ) : i === 0;
				const isMain = main ? main === c.deviceId : i === 0;
				li.innerHTML = `<input type="checkbox" value="${ c.deviceId }" ${ on ? 'checked' : '' } title="Utiliser cette caméra" />
					<input type="radio" name="cam-main" value="${ c.deviceId }" ${ isMain ? 'checked' : '' } title="Caméra de face" />
					<span title="${ label }">${ /iphone/i.test( label ) ? '📱 ' : '📷 ' }${ label }</span>`;
				li.querySelector( 'input[type=radio]' ).addEventListener( 'change', () => {

					li.querySelector( 'input[type=checkbox]' ).checked = true;

				} );
				list.appendChild( li );

			} );

		} catch ( e ) {

			status( 'Accès à la caméra refusé : autorise-le dans le navigateur.' );

		}

	}

	$( 'cam-refresh' ).addEventListener( 'click', fillCameras );
	navigator.mediaDevices?.addEventListener?.( 'devicechange', () => {

		if ( $( 'cam-list' ).querySelector( 'input' ) ) fillCameras();

	} );

	/** Caméras cochées, la caméra de face en premier. */
	function selectedCameras() {

		const list = $( 'cam-list' );
		const ids = [ ...list.querySelectorAll( 'input[type=checkbox]:checked' ) ].map( ( i ) => i.value );
		const main = list.querySelector( 'input[type=radio]:checked' )?.value;
		if ( main && ids.includes( main ) ) return [ main, ...ids.filter( ( i ) => i !== main ) ];
		return ids;

	}

	$( 'mocap-start' ).addEventListener( 'click', async () => {

		if ( session.running ) {

			stop();
			return;

		}

		if ( ! state.rig ) return;
		$( 'mocap-start' ).disabled = true;
		status( 'Chargement de la détection du corps…' );
		try {

			if ( ! $( 'cam-list' ).querySelector( 'input' ) ) await fillCameras();
			let ids = selectedCameras();
			if ( ! ids.length ) ids = [ undefined ];
			ctx.pauseAnimations();
			solver = prepareSolver( state.rig );
			await session.start( ids, { hands: $( 'mocap-hands' ).checked } );
			const preview = $( 'mocap-preview' );
			preview.querySelectorAll( 'canvas' ).forEach( ( c ) => c.remove() );
			session.cameras.forEach( ( cam ) => {

				cam.canvas = document.createElement( 'canvas' );
				preview.insertBefore( cam.canvas, $( 'countdown' ) );

			} );
			preview.hidden = false;
			if ( session.failed.length ) ids = ids.slice( 0, session.cameras.length );
			$( 'mocap-start' ).textContent = 'Arrêter la caméra';
			$( 'mocap-calib' ).disabled = false;
			$( 'mocap-rec' ).disabled = false;
			status( ids.length > 1
				? `${ ids.length } caméras : mets-toi debout face à la caméra de face, visible par toutes, puis clique « Calibrer » (obligatoire pour orienter les autres caméras).`
				: ( session.failed.length ? `Une caméra n'a pas démarré (${ session.failed[ 0 ] }). ` : '' ) + 'Recule pour être vu en entier, tiens-toi droit face à la caméra et clique « Calibrer ». Astuce : une 2e caméra sur le côté (iPhone, webcam USB) améliore les mouvements vers l\'avant / l\'arrière.' );

		} catch ( e ) {

			console.error( e );
			status( `Impossible de démarrer : ${ e.message || e }` );
			session.stop();

		} finally {

			$( 'mocap-start' ).disabled = false;

		}

	} );

	$( 'mocap-calib' ).addEventListener( 'click', async () => {

		$( 'mocap-calib' ).disabled = true;
		status( 'Calibration : reste immobile, droit, face à la caméra…' );
		try {

			const r = await session.calibrate( 2000 );
			status( `Calibré (${ r.frames } images${ r.cameras > 1 ? `, ${ r.cameras - 1 } caméra(s) orientée(s) : ${ r.angles.map( ( a ) => a + '°' ).join( ', ' ) }` : '' }). Clique « Enregistrer » quand tu es prêt.` );

		} catch ( e ) {

			status( e.message );

		} finally {

			$( 'mocap-calib' ).disabled = false;

		}

	} );

	$( 'mocap-rec' ).addEventListener( 'click', async () => {

		if ( recording ) {

			finishRecording();
			return;

		}

		// compte à rebours pour avoir le temps de se mettre en place
		const cd = $( 'countdown' );
		for ( const n of [ 3, 2, 1 ] ) {

			cd.hidden = false;
			cd.textContent = n;
			await new Promise( ( r ) => setTimeout( r, 1000 ) );

		}

		cd.hidden = true;
		if ( ! session.running ) return;
		recording = { t0: performance.now(), times: [], quats: new Map( state.rig.bones.map( ( b ) => [ b, [] ] ) ), hips: [] };
		depthSpread = 0;
		$( 'mocap-rec' ).textContent = '■ Arrêter l\'enregistrement';
		$( 'mocap-rec' ).classList.add( 'recording' );
		status( 'Enregistrement…' );

	} );

	session.addEventListener( 'frame', ( e ) => {

		drawPreview( e );
		if ( ! e.pose || ! state.rig ) return;
		let root = null;
		const hipsY = state.rig.byName.Hips.userData.restWorldP.y;
		if ( e.root ) {

			const standing = session.standing || ( session.autoStanding = Math.max( session.autoStanding || 0, e.root.hipHeight ), { hipHeight: session.autoStanding, x0: null } );
			const scale = hipsY / Math.max( 1e-3, standing.hipHeight );
			root = { y: e.root.hipHeight * scale };
			if ( $( 'mocap-move' ).checked && standing.x0 !== null && e.root.mPerX ) root.x = ( e.root.hipX - standing.x0 ) * e.root.mPerX * scale;

		}

		solvePose( state.rig, solver, e.pose, e.hands, session.calib, root );
		viewer.dirty = true;

		if ( recording ) {

			recording.times.push( ( performance.now() - recording.t0 ) / 1000 );
			for ( const [ b, list ] of recording.quats ) list.push( b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w );
			const h = state.rig.byName.Hips.position;
			recording.hips.push( h.x, h.y, h.z );
			// mouvement en profondeur (pour conseiller une 2e caméra)
			const hz = ( e.pose[ MP.hipL ].z + e.pose[ MP.hipR ].z ) / 2;
			for ( const i of [ MP.wrL, MP.wrR, MP.ankleL, MP.ankleR ] ) if ( e.pose[ i ].v > 0.5 ) depthSpread = Math.max( depthSpread, Math.abs( e.pose[ i ].z - hz ) );

		}

	} );

	function finishRecording() {

		const rec = recording;
		recording = null;
		$( 'mocap-rec' ).textContent = '● Enregistrer';
		$( 'mocap-rec' ).classList.remove( 'recording' );
		if ( ! rec || rec.times.length < 2 ) {

			status( 'Enregistrement trop court.' );
			return;

		}

		const times = Float32Array.from( rec.times );
		const tracks = [];
		for ( const [ b, list ] of rec.quats ) {

			const values = Float32Array.from( list );
			// continuité des quaternions (pas d'inversion de signe entre deux images)
			for ( let f = 1; f < times.length; f ++ ) {

				const d = values[ f * 4 - 4 ] * values[ f * 4 ] + values[ f * 4 - 3 ] * values[ f * 4 + 1 ] + values[ f * 4 - 2 ] * values[ f * 4 + 2 ] + values[ f * 4 - 1 ] * values[ f * 4 + 3 ];
				if ( d < 0 ) for ( let k = 0; k < 4; k ++ ) values[ f * 4 + k ] *= - 1;

			}

			tracks.push( new THREE.QuaternionKeyframeTrack( `${ b.uuid }.quaternion`, times, values ) );

		}

		tracks.push( new THREE.VectorKeyframeTrack( `${ state.rig.byName.Hips.uuid }.position`, times, Float32Array.from( rec.hips ) ) );
		count ++;
		const clip = new THREE.AnimationClip( `Capture ${ count }`, times[ times.length - 1 ], tracks );
		clip.userData = { jointOf: Object.fromEntries( state.rig.bones.map( ( b ) => [ b.uuid, b.userData.joint ] ) ) };
		ctx.addClip( clip );
		const fps = Math.round( times.length / times[ times.length - 1 ] );
		let msg = `« ${ clip.name } » enregistrée : ${ clip.duration.toFixed( 1 ) } s à ${ fps } i/s, ajoutée aux animations (et à l'export).`;
		if ( session.cameras.length < 2 && depthSpread > 0.35 ) msg += ' Beaucoup de mouvement vers l\'avant / l\'arrière : ajoute une 2e caméra sur le côté (iPhone ou autre) pour un résultat plus juste sur ce type de geste.';
		status( msg );

	}

	function stop() {

		if ( recording ) finishRecording();
		session.stop();
		$( 'mocap-preview' ).hidden = true;
		$( 'mocap-start' ).textContent = 'Démarrer la caméra';
		$( 'mocap-calib' ).disabled = true;
		$( 'mocap-rec' ).disabled = true;
		if ( state.rig ) resetPose( state.rig );
		viewer.dirty = true;

	}

	const LINKS = [ [ 11, 12 ], [ 11, 13 ], [ 13, 15 ], [ 12, 14 ], [ 14, 16 ], [ 11, 23 ], [ 12, 24 ], [ 23, 24 ], [ 23, 25 ], [ 25, 27 ], [ 24, 26 ], [ 26, 28 ], [ 27, 31 ], [ 28, 32 ], [ 0, 7 ], [ 0, 8 ] ];
	function drawPreview() {

		session.cameras.forEach( ( cam, i ) => {

			const canvas = cam.canvas;
			if ( ! canvas ) return;
			const v = cam.video;
			if ( ! v.videoWidth ) return;
			const w = 300;
			const h = Math.round( w * v.videoHeight / v.videoWidth );
			if ( canvas.width !== w || canvas.height !== h ) {

				canvas.width = w;
				canvas.height = h;

			}

			const g = canvas.getContext( '2d' );
			// effet miroir : plus naturel pour se voir
			g.save();
			g.translate( w, 0 );
			g.scale( - 1, 1 );
			g.drawImage( v, 0, 0, w, h );
			const img = cam.last && cam.last.image;
			if ( img ) {

				g.strokeStyle = '#46c28e';
				g.lineWidth = 2;
				for ( const [ a, b ] of LINKS ) {

					if ( ( img[ a ].visibility ?? 1 ) < 0.5 || ( img[ b ].visibility ?? 1 ) < 0.5 ) continue;
					g.beginPath();
					g.moveTo( img[ a ].x * w, img[ a ].y * h );
					g.lineTo( img[ b ].x * w, img[ b ].y * h );
					g.stroke();

				}

			}

			g.restore();
			if ( recording ) {

				g.fillStyle = '#ef6a6a';
				g.beginPath();
				g.arc( 14, 14, 6, 0, Math.PI * 2 );
				g.fill();

			}

		} );

	}

	return { stop, session };

}
