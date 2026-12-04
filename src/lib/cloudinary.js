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

// Détourage dans le navigateur : pas de clé ni de quota. Le modèle (~40 Mo) est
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
  return new File([blob], 'photo_nobg.png', { type: 'image/png' })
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
