import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';

/**
 * Vue 3D d'AutoRig : rendu à la demande, cadrage, picking sur le mesh,
 * repères, squelette dessiné par-dessus le modèle, animation.
 */
export class Viewer extends EventTarget {

	constructor( container ) {

		super();
		this.container = container;
		this.renderer = new THREE.WebGLRenderer( { antialias: true, preserveDrawingBuffer: true } );
		this.renderer.setPixelRatio( Math.min( window.devicePixelRatio, 2 ) );
		this.renderer.toneMapping = THREE.NeutralToneMapping;
		container.appendChild( this.renderer.domElement );

		this.scene = new THREE.Scene();
		this.scene.background = new THREE.Color( 0x1d2128 );
		const pmrem = new THREE.PMREMGenerator( this.renderer );
		this.scene.environment = pmrem.fromScene( new RoomEnvironment(), 0.04 ).texture;
		this.scene.environmentIntensity = 0.9;
		this.scene.add( new THREE.HemisphereLight( 0xffffff, 0x444455, 0.6 ) );
		const sun = new THREE.DirectionalLight( 0xffffff, 1.6 );
		sun.position.set( 3, 5, 4 );
		this.scene.add( sun );

		this.grid = new THREE.GridHelper( 10, 20, 0x4a5160, 0x323844 );
		this.grid.material.transparent = true;
		this.grid.material.opacity = 0.6;
		this.scene.add( this.grid );

		this.camera = new THREE.PerspectiveCamera( 35, 1, 0.01, 1000 );
		this.camera.position.set( 0, 1, 4 );
		this.controls = new OrbitControls( this.camera, this.renderer.domElement );
		this.controls.enableDamping = true;
		this.controls.addEventListener( 'change', () => {

			this.dirty = true;

		} );

		this.overlay = new THREE.Group(); // repères + squelette, dessinés par-dessus
		this.overlay.renderOrder = 10;
		this.scene.add( this.overlay );
		this.markers = new Map();
		this.skeletonLines = null;

		this.timer = new THREE.Timer();
		this.mixer = null;
		this.model = null;
		this.pickTargets = [];
		this.dirty = true;
		this.raycaster = new THREE.Raycaster();
		this.raycaster.firstHitOnly = false;

		this.setupPointer();
		new ResizeObserver( () => this.resize() ).observe( container );
		this.resize();
		this.renderer.setAnimationLoop( () => this.tick() );

	}

	setupPointer() {

		const el = this.renderer.domElement;
		let down = null;
		el.addEventListener( 'pointerdown', ( e ) => {

			down = { x: e.clientX, y: e.clientY };

		} );
		el.addEventListener( 'pointerup', ( e ) => {

			if ( ! down ) return;
			const moved = Math.hypot( e.clientX - down.x, e.clientY - down.y );
			down = null;
			if ( moved > 5 || e.button !== 0 ) return;
			this.dispatchEvent( Object.assign( new Event( 'pick' ), { ray: this.rayFromEvent( e ), hits: this.pick( e ), marker: this.pickMarker( e ) } ) );

		} );

	}

	rayFromEvent( e ) {

		const r = this.renderer.domElement.getBoundingClientRect();
		const ndc = new THREE.Vector2( ( ( e.clientX - r.left ) / r.width ) * 2 - 1, - ( ( e.clientY - r.top ) / r.height ) * 2 + 1 );
		this.raycaster.setFromCamera( ndc, this.camera );
		return this.raycaster.ray.clone();

	}

	pick( e ) {

		this.rayFromEvent( e );
		return this.raycaster.intersectObjects( this.pickTargets, false );

	}

	pickMarker( e ) {

		this.rayFromEvent( e );
		const hits = this.raycaster.intersectObjects( [ ...this.markers.values() ], false );
		return hits.length ? hits[ 0 ].object.userData.id : null;

	}

	resize() {

		const w = this.container.clientWidth || 1;
		const h = this.container.clientHeight || 1;
		this.renderer.setSize( w, h );
		this.camera.aspect = w / h;
		this.camera.updateProjectionMatrix();
		this.dirty = true;

	}

	tick() {

		this.timer.update();
		const dt = this.timer.getDelta();
		const moving = this.controls.update();
		if ( this.mixer && this.playing ) {

			this.mixer.update( dt );
			this.dirty = true;
			this.dispatchEvent( new Event( 'frame' ) );

		}

		if ( this.skeletonLines && this.dirty ) this.updateSkeletonLines();
		if ( this.dirty || moving ) this.render();

	}

	render() {

		// repères de taille constante à l'écran
		for ( const m of this.markers.values() ) m.scale.setScalar( this.camera.position.distanceTo( m.position ) * 0.0075 * ( m.userData.active ? 1.45 : 1 ) );
		this.renderer.render( this.scene, this.camera );
		this.dirty = false;

	}

	setModel( object, pickTargets = [] ) {

		if ( this.model ) this.scene.remove( this.model );
		this.model = object;
		this.pickTargets = pickTargets;
		if ( object ) this.scene.add( object );
		this.dirty = true;

	}

	/** Cadre la caméra : 'front' (de face), 'side' (profil gauche) ou '3/4'. */
	frame( view = 'front', box = null ) {

		if ( ! this.model ) return;
		box = box || new THREE.Box3().setFromObject( this.model );
		if ( box.isEmpty() ) return;
		const size = box.getSize( new THREE.Vector3() );
		const center = box.getCenter( new THREE.Vector3() );
		const fit = Math.max( size.y, size.x / this.camera.aspect ) * 0.55;
		const dist = fit / Math.tan( THREE.MathUtils.degToRad( this.camera.fov / 2 ) ) * 1.08;
		const dir = view === 'side' ? new THREE.Vector3( 1, 0, 0 ) : view === 'front' ? new THREE.Vector3( 0, 0, 1 ) : new THREE.Vector3( 0.7, 0.25, 1 ).normalize();
		this.camera.near = dist / 200;
		this.camera.far = dist * 50;
		this.camera.position.copy( center ).addScaledVector( dir, dist + size.z / 2 );
		this.camera.updateProjectionMatrix();
		this.controls.target.copy( center );
		const gridSize = Math.pow( 10, Math.ceil( Math.log10( Math.max( size.length(), 1e-3 ) * 2 ) ) );
		this.grid.scale.setScalar( gridSize / 10 );
		this.grid.position.set( center.x, box.min.y, center.z );
		this.controls.update();
		this.dirty = true;

	}

	// --- Repères ------------------------------------------------------------------

	setMarker( id, position, color, active = false ) {

		let m = this.markers.get( id );
		if ( ! position ) {

			if ( m ) {

				this.overlay.remove( m );
				this.markers.delete( id );

			}

			this.dirty = true;
			return;

		}

		if ( ! m ) {

			m = new THREE.Mesh( new THREE.SphereGeometry( 1, 20, 14 ), new THREE.MeshBasicMaterial( { color, depthTest: false, transparent: true } ) );
			m.renderOrder = 20;
			m.userData.id = id;
			this.overlay.add( m );
			this.markers.set( id, m );

		}

		m.position.copy( position );
		m.userData.active = active;
		m.material.color.setHex( color );
		m.material.opacity = active ? 1 : 0.85;
		this.dirty = true;

	}

	clearMarkers() {

		for ( const m of this.markers.values() ) this.overlay.remove( m );
		this.markers.clear();
		this.dirty = true;

	}

	setMarkersVisible( on ) {

		for ( const m of this.markers.values() ) m.visible = on;
		this.dirty = true;

	}

	// --- Squelette ------------------------------------------------------------------

	showSkeleton( bones ) {

		if ( this.skeletonLines ) {

			this.overlay.remove( this.skeletonLines );
			this.overlay.remove( this.jointPoints );
			this.skeletonLines = null;

		}

		if ( ! bones ) return;
		this.skelBones = bones;
		const pairs = bones.filter( ( b ) => b.parent && b.parent.isBone );
		const g = new THREE.BufferGeometry();
		g.setAttribute( 'position', new THREE.BufferAttribute( new Float32Array( pairs.length * 6 ), 3 ) );
		const colors = new Float32Array( pairs.length * 6 );
		pairs.forEach( ( b, i ) => {

			const c = new THREE.Color( b.userData.side > 0 ? 0x5b9dff : b.userData.side < 0 ? 0xff7b7b : 0xf5c542 );
			c.toArray( colors, i * 6 );
			c.clone().multiplyScalar( 0.7 ).toArray( colors, i * 6 + 3 );

		} );
		g.setAttribute( 'color', new THREE.BufferAttribute( colors, 3 ) );
		this.skeletonLines = new THREE.LineSegments( g, new THREE.LineBasicMaterial( { vertexColors: true, depthTest: false, transparent: true } ) );
		this.skeletonLines.renderOrder = 15;
		this.skeletonLines.frustumCulled = false;
		this.skelPairs = pairs;

		const pg = new THREE.BufferGeometry();
		pg.setAttribute( 'position', new THREE.BufferAttribute( new Float32Array( bones.length * 3 ), 3 ) );
		this.jointPoints = new THREE.Points( pg, new THREE.PointsMaterial( { color: 0xffffff, size: 5, sizeAttenuation: false, depthTest: false, transparent: true } ) );
		this.jointPoints.renderOrder = 16;
		this.jointPoints.frustumCulled = false;
		this.overlay.add( this.skeletonLines, this.jointPoints );
		this.updateSkeletonLines();

	}

	updateSkeletonLines() {

		const v = new THREE.Vector3();
		const pos = this.skeletonLines.geometry.attributes.position;
		this.skelPairs.forEach( ( b, i ) => {

			b.parent.getWorldPosition( v );
			pos.setXYZ( i * 2, v.x, v.y, v.z );
			b.getWorldPosition( v );
			pos.setXYZ( i * 2 + 1, v.x, v.y, v.z );

		} );
		pos.needsUpdate = true;
		const pp = this.jointPoints.geometry.attributes.position;
		this.skelBones.forEach( ( b, i ) => {

			b.getWorldPosition( v );
			pp.setXYZ( i, v.x, v.y, v.z );

		} );
		pp.needsUpdate = true;

	}

	setSkeletonVisible( on ) {

		if ( this.skeletonLines ) {

			this.skeletonLines.visible = on;
			this.jointPoints.visible = on;

		}

		this.dirty = true;

	}

	// --- Animation --------------------------------------------------------------------

	play( root, clip ) {

		if ( this.mixer ) this.mixer.stopAllAction();
		if ( ! clip ) {

			this.mixer = null;
			this.playing = false;
			this.dirty = true;
			return;

		}

		this.mixer = new THREE.AnimationMixer( root );
		this.mixer.clipAction( clip ).play();
		this.playing = true;
		this.dirty = true;

	}

}

export function disposeObject( root ) {

	root.traverse( ( o ) => {

		if ( o.geometry ) o.geometry.dispose();

	} );

}
