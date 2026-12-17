# AutoRig — rigging automatique compatible Mixamo

Appli d'auto-rigging qui tourne entièrement dans le navigateur (aucun envoi de
fichier sur un serveur), sur la même base que 3D Converter : tu importes ton
personnage, tu places quelques repères dessus, et AutoRig génère le squelette,
le skinning et le rig du visage. Le résultat s'exporte en **FBX** ou **GLB** et
accepte directement les animations **Mixamo**.

1. **Modèle** : dépose ton perso (GLB, FBX, OBJ, DAE, USDZ, 3DS, PLY, STL…). Il est
   posé au sol, centré, et redressé automatiquement s'il est couché ou de dos
   (boutons ↻ pour corriger à la main). Un modèle déjà riggé est figé dans sa
   pose actuelle puis re-riggé.
2. **Type de rig** :
   | Niveau | Os | Contenu |
   | --- | --- | --- |
   | Léger | 25 | Mixamo « sans doigts » |
   | Standard Mixamo | 65 | hiérarchie et noms exacts de Mixamo (`mixamorig:Hips`…) |
   | Détaillé | 73 | standard + 8 os de twist (bras, avant-bras, cuisses, tibias) |

   | Visage | Contenu |
   | --- | --- |
   | Aucun | — |
   | Blendshapes | 24 shape keys aux noms **ARKit** (`jawOpen`, `eyeBlinkLeft`, `mouthSmileLeft`…) + os des yeux |
   | Os du visage | mâchoire, yeux, paupières, sourcils, lèvres, coins de la bouche, joues (15 os) |
3. **Repères** : menton, poignets, coudes, genoux, aine (+ yeux et bouche si le
   visage est riggé). Un placement automatique est proposé à l'import, il suffit
   de corriger : clique un repère dans la liste puis sur le modèle. Le point est
   placé **au cœur du membre** (milieu entre l'entrée et la sortie du rayon), en
   symétrie si l'option est cochée.
4. **Générer le rig** : quelques dixièmes de seconde à quelques secondes.
5. **Tester** : animation de test intégrée, ou charge des animations Mixamo
   (FBX, « Without Skin » suffit) : elles sont re-ciblées sur ton perso, même
   s'il est en A-pose. Affichage des poids par os et curseurs des blendshapes.
6. **Capture de mouvement** : filme-toi à la webcam, le perso bouge en direct ;
   « Enregistrer » (compte à rebours de 3 s) crée une animation jouable et
   exportée avec les autres. Options : doigts (détection des mains),
   déplacements (hauteur et translation du bassin). **Plusieurs caméras en même
   temps** : coche-les dans la liste (cam du MacBook, iPhone via Continuity
   Camera, webcams USB…) et choisis la caméra de face (◉) ; les autres se
   placent sur les côtés ou en biais. Leurs points sont fusionnés (chaque caméra
   est fiable dans son plan image, peu dans l'axe où elle regarde), ce qui
   corrige la profondeur. « Calibrer » (debout, droit, face à la caméra de face,
   vu par toutes) mémorise la pose neutre et calcule l'angle de chaque caméra.
   Avec une seule caméra, l'appli conseille d'ajouter un angle quand un
   enregistrement contient beaucoup de mouvement vers l'avant / l'arrière.
7. **Exporter** en FBX ou GLB, avec les animations chargées et enregistrées.

## Lancer l'appli

Prérequis : [Node.js](https://nodejs.org) 18 ou plus récent.

```bash
npm install      # installe les dépendances et copie assimp (WebAssembly) dans public/vendor
npm run dev      # lance l'appli sur http://localhost:5173
npm test         # tests du skinning et de l'écrivain FBX
```

Version de production (fichiers statiques dans `dist/`, à héberger n'importe où) :

```bash
npm run build
npm run preview
```

## Télécharger une version prête à l'emploi (GitHub)

Même fonctionnement que 3D Converter : le workflow `.github/workflows/build.yml`
construit l'appli à chaque push.

- **Onglet Actions** → dernier run « build » → section **Artifacts** :
  `autorig-windows` (`.exe`), `autorig-macos`, `autorig-linux` et `autorig-web`.
- **Onglet Releases** : les mêmes fichiers zippés, dans la Release `v<version>`
  (version lue dans `package.json`, à chaque push sur `main`).

Les exécutables sont autonomes (Node.js embarqué) : un double-clic lance un petit
serveur local et ouvre l'appli dans le navigateur. Garde la fenêtre ouverte.

- **Windows** : SmartScreen peut avertir (exécutable non signé) → « Informations
  complémentaires » → « Exécuter quand même ».
- **macOS** : clic droit → **Ouvrir** la première fois (exécutable non notarié).

Construire l'exécutable soi-même : `npm run build:exe` → `release/autorig(.exe)`.
Publication en ligne (`.github/workflows/pages.yml`) : à activer une fois dans
*Settings → Pages → Source : GitHub Actions*.

## Exports

| Sortie | Contenu |
| --- | --- |
| **FBX** 7.4 binaire | squelette `mixamorig:` (LimbNode), skin (4 influences max par sommet), bind pose, blendshapes (BlendShape / Shape), animations (une pile par clip), textures embarquées. Lisible par Blender, Unity, Unreal, Maya. |
| **GLB** | squelette, skin, morph targets nommés (shape keys dans Blender), animations, matériaux PBR complets. |

Les deux exports ont été vérifiés à l'import dans Blender 5.3 (armature, groupes
de sommets, shape keys, action qui déforme le mesh).

Animations Mixamo : le chemin le plus fiable est de télécharger les animations
sur mixamo.com (FBX, « Without Skin ») et de les charger dans AutoRig, qui les
applique à ton perso et les inclut dans l'export. On peut aussi uploader le FBX
exporté (niveau Standard) sur Mixamo, qui essaie de reprendre un squelette
existant, mais Mixamo refuse parfois les squelettes qu'il n'a pas créés
(« unable to map your existing skeleton »). Dans Unity, choisis
*Animation Type : Humanoid*.

## Comment ça marche

- **Squelette** (`src/rig/skeleton.js`) : les repères donnent les articulations
  principales ; le reste est déduit de la géométrie (tranches du mesh pour la
  colonne et les chevilles, bout des pieds, analyse de la main pour les doigts :
  axe de la paume, répartition des 4 doigts, pouce côté avant). Les os ont l'axe Y
  vers l'enfant, comme Mixamo.
- **Skinning** (`src/rig/skinCore.js`, dans un Web Worker) : *geodesic voxel
  binding*. Le mesh est voxelisé (surface + volume), puis pour chaque os on
  calcule la distance **à travers le volume** du personnage (Dijkstra). Une main
  posée contre la cuisse n'influence donc pas la cuisse. Poids = 1/distance⁴ sur
  les os proches, lissés sur la surface, 4 influences par sommet.
- **Visage** (`src/rig/face.js`) : régions (paupières, sourcils, coins de la
  bouche, lèvres, mâchoire, joues…) calculées à partir de l'écart entre les yeux,
  donc indépendantes de l'échelle ; elles servent aux shape keys ARKit ou aux
  poids des os du visage. Les globes oculaires séparés suivent les os des yeux.
- **Animations Mixamo** (`src/rig/retarget.js`) : transfert des rotations monde
  avec alignement des poses de repos (T-pose Mixamo → A-pose du perso…) et mise à
  l'échelle du déplacement des hanches.

## Capture de mouvement : détails

- Détection : MediaPipe Pose (33 points 3D) et Hand Landmarker (21 points par
  main), en WebAssembly + WebGL, **en local** ; les modèles sont copiés dans
  `public/vendor/mediapipe` par `npm install` (hors-ligne ensuite).
- Solveur (`src/mocap/solver.js`) : bassin, colonne et tête par repères
  complets (torsion comprise), membres et doigts par direction, torsion des
  mains, filtre One Euro contre le tremblement.
- Kinect : sur Mac, la Kinect (Xbox 360 / Xbox One) n'apparaît pas comme une
  webcam et son suivi du squelette n'existe que dans le SDK Windows de
  Microsoft ; le navigateur ne peut donc pas l'utiliser. N'importe quelle webcam
  (ou l'iPhone) fait l'affaire.
- iPhone : Continuity Camera (macOS 13+ / iOS 16+, même identifiant Apple,
  Wi-Fi et Bluetooth activés). L'iPhone apparaît alors comme une caméra dans
  Chrome ou Safari, utilisable en même temps que la caméra du Mac.

## Structure du code

```
index.html               interface (étapes à gauche, vue 3D à droite)
src/main.js              logique de l'interface
src/viewer.js            vue 3D (Three.js), picking, repères, squelette
src/export.js            export FBX / GLB
src/rig/landmarks.js     repères, placement auto, symétrie
src/rig/sampler.js       requêtes géométriques sur les sommets
src/rig/skeleton.js      génération du squelette (léger / standard / détaillé, visage)
src/rig/skinCore.js      skinning géodésique (voxels + Dijkstra)
src/rig/skin.worker.js   Web Worker du skinning
src/rig/face.js          blendshapes ARKit et poids des os du visage
src/rig/build.js         préparation du mesh, os Three.js, SkinnedMesh
src/rig/retarget.js      animations Mixamo, animation de test
src/mocap/               capture de mouvement (caméras, fusion, solveur, interface)
src/io/                  import (repris de 3D Converter) et écrivain FBX
desktop/, scripts/, launchers/, .github/workflows/   même infra que 3D Converter
```

## Limites connues

- Le perso doit être debout, bras écartés du corps (T-pose ou A-pose). Des mains
  collées aux cuisses ou des doigts fusionnés donnent des poids moins propres :
  passe la qualité du skinning sur « Fine ».
- Les blendshapes sont générées par déformation procédurale des régions du
  visage : elles donnent une bonne base (et les bons noms ARKit) mais un
  sculpteur fera mieux sur un visage réaliste. Si la bouche n'a pas d'intérieur
  modélisé, `jawOpen` ouvre un trou.
- Les accessoires flottants près du cou (grosses mèches de cheveux, col…) peuvent
  hériter d'un peu de poids des épaules : vérifie avec « Poids de l'os ».
- Les pistes de blendshapes des animations ne sont exportées qu'en GLB.
