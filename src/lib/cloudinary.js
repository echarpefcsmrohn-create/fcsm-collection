const CLOUD_NAME = 'dxwjoflqn'
const UPLOAD_PRESET = 'fcsm_unsigned'

export function compressImage(dataUrl, maxW = 800) {
  return new Promise(resolve => {
    const img = new Image()
    img.onload = () => {
      const scale = Math.min(1, maxW / img.width)
      const c = document.createElement('canvas')
      c.width = img.width * scale
      c.height = img.height * scale
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height)
      resolve(c.toDataURL('image/jpeg', 0.72))
    }
    img.src = dataUrl
  })
}

export async function uploadToCloudinary(file) {
  const form = new FormData()
  form.append('file', file)
  form.append('upload_preset', UPLOAD_PRESET)
  form.append('folder', 'fcsm-collection')
  const r = await fetch(`https://api.cloudinary.com/v1_1/${CLOUD_NAME}/image/upload`, {
    method: 'POST', body: form
  })
  if (!r.ok) throw new Error('Upload Cloudinary échoué')
  const data = await r.json()
  return data.secure_url
}

// Détourage dans le navigateur : pas de clé ni de quota. Le modèle (~80 Mo) est
// téléchargé à la 1re utilisation puis mis en cache, et le module n'est chargé qu'à la demande.
export async function removeBackground(file, onStatus) {
  const notify = (msg) => { if (onStatus) onStatus(msg) }
  notify('🪄 Préparation du détourage...')
  const { removeBackground: detourer } = await import('@imgly/background-removal')
  const blob = await detourer(file, {
    model: 'isnet_fp16', // le plus précis (~80 Mo) ; la version quint8 laissait des taches dans le fond
    output: { format: 'image/png' },
    progress: (key, current, total) => {
      if (key.startsWith('fetch') && total) notify(`🪄 Téléchargement du modèle ${Math.round((current / total) * 100)} %`)
      else if (key.startsWith('compute')) notify('🪄 Détourage en cours...')
    },
  })
  notify('🪄 Nettoyage du détourage...')
  return new File([await nettoyerMasque(blob, file)], 'photo_nobg.png', { type: 'image/png' })
}

const SEUIL_FOND = 24      // alpha en dessous duquel un pixel est considéré comme du fond
const TAILLE_MIN = 0.02    // composante < 2 % de la plus grande = voile ou résidu, supprimée

// Remplit les pixels atteignables depuis `departs` en passant par `passable(i)`. Retourne leur nombre.
function inonder(departs, passable, marque, valeur, w, h, file) {
  let debut = 0, fin = 0
  for (const i of departs) if (!marque[i] && passable(i)) { marque[i] = valeur; file[fin++] = i }
  while (debut < fin) {
    const i = file[debut++], x = i % w
    const voisins = [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i >= w ? i - w : -1, i < w * (h - 1) ? i + w : -1]
    for (const v of voisins) if (v >= 0 && !marque[v] && passable(v)) { marque[v] = valeur; file[fin++] = v }
  }
  return fin
}

// Le modèle rend parfois l'intérieur semi-transparent (bleu nuit, lettres blanches) et laisse un voile
// sur le fond. On garde l'objet principal, on le rend 100 % opaque (trous compris), le reste devient
// transparent, et on reprend les couleurs de la photo d'origine.
async function nettoyerMasque(sortie, source) {
  const masque = await createImageBitmap(sortie)
  const w = masque.width, h = masque.height, n = w * h
  const canvas = document.createElement('canvas')
  canvas.width = w; canvas.height = h
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  ctx.drawImage(masque, 0, 0)
  const alpha = new Uint8Array(n)
  const px = ctx.getImageData(0, 0, w, h).data
  for (let i = 0; i < n; i++) alpha[i] = px[i * 4 + 3]

  // 1. Composantes connexes de l'objet ; on ne garde que les grosses
  const etiquette = new Int32Array(n), file = new Int32Array(n), tailles = [0]
  const objet = i => alpha[i] >= SEUIL_FOND
  for (let i = 0; i < n; i++) {
    if (!etiquette[i] && objet(i)) tailles.push(inonder([i], objet, etiquette, tailles.length, w, h, file))
  }
  const plusGrande = Math.max(...tailles)
  if (!plusGrande) return sortie // rien de détecté : on rend la sortie du modèle telle quelle
  const garde = tailles.map(t => t >= plusGrande * TAILLE_MIN)

  // 2. Fond = ce qui est relié au bord de l'image sans traverser l'objet gardé (les trous intérieurs se remplissent)
  const dehors = new Uint8Array(n)
  const bords = []
  for (let x = 0; x < w; x++) bords.push(x, (h - 1) * w + x)
  for (let y = 0; y < h; y++) bords.push(y * w, y * w + w - 1)
  inonder(bords, i => !garde[etiquette[i]], dehors, 1, w, h, file)

  // 3. Couleurs de la photo d'origine (sinon celles du modèle), alpha net
  const photo = await createImageBitmap(source).catch(() => null)
  if (photo && photo.width === w && photo.height === h) ctx.drawImage(photo, 0, 0)
  const image = ctx.getImageData(0, 0, w, h)
  for (let i = 0; i < n; i++) image.data[i * 4 + 3] = dehors[i] ? 0 : 255
  ctx.putImageData(image, 0, 0)
  return new Promise((ok, ko) => canvas.toBlob(b => b ? ok(b) : ko(new Error('Export PNG impossible')), 'image/png'))
}

/**
 * Insère des transformations Cloudinary dans une URL existante.
 * Cloudinary génère la variante à la volée et la met en cache : aucun
 * ré-upload nécessaire, les photos d'origine restent intactes.
 */
export function cldUrl(url, width = 400, opts = {}) {
  if (!url || typeof url !== 'string') return url
  if (!url.includes('/upload/')) return url          // pas une URL Cloudinary
  if (/\/upload\/[^/]*[wq]_\d/.test(url)) return url // déjà transformée

  const crop = opts.fit === 'cover' ? 'c_fill' : 'c_limit'
  // dpr_auto : 2x sur écrans haute densité · q_auto : qualité adaptée
  // f_auto : WebP/AVIF selon le navigateur
  return url.replace('/upload/', `/upload/${crop},w_${width},q_auto,f_auto,dpr_auto/`)
}
