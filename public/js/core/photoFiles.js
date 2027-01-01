// Photo checks shared by the listing form and bulk upload. Browser only:
// shrinkPhoto uses the page's imageCompression script.
const HEIC_TYPES = ['image/heic', 'image/heif'];
const ALLOWED_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', ...HEIC_TYPES];
const HEIC_CONVERTER = 'https://cdn.jsdelivr.net/npm/heic-to@1.6.7/dist/heic-to.min.js';
const MAX_IMAGE_SIDE = 1920;
const MAX_IMAGE_SIZE = 10 * 1024 * 1024;

// Some Android pickers (Files app, cloud providers like Google Photos/Drive)
// hand back a File with an empty .type, so fall back to the extension.
const EXTENSION_TYPES = {
    jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp',
    heic: 'image/heic', heif: 'image/heif',
    mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm',
    '3gp': 'video/3gpp', '3gpp': 'video/3gpp'
};

export function getFileType(file) {
    if (file.type) return file.type;
    const ext = file.name.split('.').pop().toLowerCase();
    return EXTENSION_TYPES[ext] || '';
}

// What to tell the seller about the first photo we can't take, or '' if all are fine.
export function photoProblem(files) {
    const invalidFile = files.find(f => !ALLOWED_IMAGE_TYPES.includes(getFileType(f)));
    if (invalidFile) {
        return `Invalid file type: ${getFileType(invalidFile) || 'unknown'} is not a valid type. Use JPG, PNG, WebP, or HEIC.`;
    }

    const oversizedFile = files.find(f => f.size >= MAX_IMAGE_SIZE);
    return oversizedFile ? `"${oversizedFile.name}" is too large.` : '';
}

function withLimit(promise, seconds) {
    let timer;
    const limit = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Took over ${seconds} seconds`)), seconds * 1000);
    });
    return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
}

let failedDownloads = 0;

async function loadConverter() {
    try {
        // Browsers remember a failed import by its address, so a retry needs a new one.
        return await withLimit(import(HEIC_CONVERTER + (failedDownloads ? `?retry=${failedDownloads}` : '')), 30);
    } catch (err) {
        failedDownloads++;
        throw err;
    }
}

// Safari opens HEIC itself. Other browsers download the converter the first time one is picked.
async function heicToJpeg(file, failuresWhenPicked) {
    const photo = await createImageBitmap(file).catch(async () => {
        // Photos picked together fail together, instead of each waiting out the limit.
        if (failedDownloads !== failuresWhenPicked) throw new Error('The HEIC converter did not load');
        const { heicTo } = await loadConverter();
        return withLimit(heicTo({ blob: file, type: 'bitmap' }), 60);
    });
    const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(photo.width, photo.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(photo.width * scale);
    canvas.height = Math.round(photo.height * scale);
    canvas.getContext('2d').drawImage(photo, 0, 0, canvas.width, canvas.height);
    photo.close();
    const jpeg = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.9));
    if (!jpeg) throw new Error('Could not save the photo as a JPEG');
    return new File([jpeg], file.name, { type: 'image/jpeg' });
}

// One at a time: an open phone photo takes about 50 MB of memory.
let lastHeic = Promise.resolve();

// Always gives back a photo every browser can show. Throws if a HEIC can't be opened.
// quality: how much of the photo's detail to keep, up to 1
export async function shrinkPhoto(file, quality = 1) {
    if (HEIC_TYPES.includes(getFileType(file))) {
        const heic = file;
        const failuresWhenPicked = failedDownloads;
        const jpeg = lastHeic.then(() => heicToJpeg(heic, failuresWhenPicked));
        lastHeic = jpeg.catch(() => {});
        file = await jpeg;
    }

    // imageCompression refuses a photo that doesn't say what it is, as some Android pickers' don't
    if (!file.type) file = new File([file], file.name, { type: getFileType(file) });

    try {
        return await imageCompression(file, {
            maxSizeMB: 1,
            maxWidthOrHeight: MAX_IMAGE_SIDE,
            initialQuality: quality,
            useWebWorker: true
        });
    } catch (err) {
        console.error(`Failed to compress "${file.name}", using original:`, err);
        return file;
    }
}
