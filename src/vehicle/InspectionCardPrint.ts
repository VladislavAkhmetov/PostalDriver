import * as THREE from 'three';
import frontUrl from '../assets/cabin/inspection-1998-front.webp?url';
import backUrl from '../assets/cabin/inspection-1998-back.webp?url';

// The supplied 1998 print was dressed for the UAZ-452 with its POST_PLATE
// registration (М 417 ВН 02). Both textures have the same UV orientation.
// The back contains the weak ink
// visible through the paper; looking at the back of the mesh mirrors it.
const front = new THREE.Texture();
const back = new THREE.Texture();
let loading: Promise<void> | undefined;

export function loadInspectionCardPrint(): Promise<void> {
  if (!loading) {
    const loader = new THREE.TextureLoader();
    const load = async (texture: THREE.Texture, url: string) => {
      const image = await loader.loadAsync(url);
      texture.source = image.source;
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.needsUpdate = true;
    };
    loading = Promise.all([load(front, frontUrl), load(back, backUrl)]).then(() => {});
  }
  return loading;
}

export function inspectionCardPrint() {
  // Standalone cabin previews can construct the cabin without loading the van.
  void loadInspectionCardPrint();
  return { front, back };
}
