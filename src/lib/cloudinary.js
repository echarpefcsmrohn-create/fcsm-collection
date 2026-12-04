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

export async function uploadToCloudinary(file, folder = 'fcsm-collection') {
  const form = new FormData()
  form.append('file', file)
  form.append('upload_preset', UPLOAD_PRESET)
  form.append('folder', folder)
  const r = await fetch(`https://api.cloudinary.com/v1_1/${CLOUD_NAME}/image/upload`, {
    method: 'POST', body: form
  })
  if (!r.ok) throw new Error('Upload Cloudinary échoué')
  const data = await r.json()
  return data.secure_url
}

// Cloudinary refuse toute transformation au-delà de 25 Mpx, or un iPhone fait jusqu'à 48 Mpx :
// on ramène le grand côté à 2500 px (~5 Mpx) avant l'envoi, ce qui allège aussi l'upload en 4G.
async function reduire(file, max = 2500) {
  const image = await createImageBitmap(file).catch(() => null)
  if (!image) return file // format illisible par le navigateur : on envoie tel quel
  const echelle = Math.min(1, max / Math.max(image.width, image.height))
  if (echelle === 1) return file
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(image.width * echelle)
  canvas.height = Math.round(image.height * echelle)
  canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height)
  const blob = await new Promise(ok => canvas.toBlob(ok, 'image/jpeg', 0.92))
  return blob ? new File([blob], 'photo.jpg', { type: 'image/jpeg' }) : file
}

// Détourage par Cloudinary (e_background_removal) : la photo brute est envoyée dans un dossier à part,
// Cloudinary calcule le détourage (réponse 423 tant que ce n'est pas prêt), puis on récupère le PNG.
// L'app l'enregistre ensuite comme avant : vignettes, cldUrl et empreintes visuelles ne changent pas.
export async function removeBackground(file, onStatus) {
  const notify = (msg) => { if (onStatus) onStatus(msg) }
  notify('🪄 Envoi de la photo...')
  const brute = await uploadToCloudinary(await reduire(file), 'fcsm-originaux')
  const url = brute.replace('/upload/', '/upload/e_background_removal/f_png/')
  notify('🪄 Détourage en cours...')
  for (let essai = 0; essai < 30; essai++) {
    const r = await fetch(url)
    if (r.ok) return new File([await r.blob()], 'photo_nobg.png', { type: 'image/png' })
    if (r.status !== 423) throw new Error(`Détourage impossible (${r.headers.get('X-Cld-Error') || 'erreur ' + r.status})`)
    await new Promise(ok => setTimeout(ok, 2000))
  }
  throw new Error('Détourage trop long')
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
