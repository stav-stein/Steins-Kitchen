const express = require('express');
const multer = require('multer');
const { getStore } = require('../services/store');

const router = express.Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
  fileFilter: (_, file, cb) => {
    if (file.mimetype.startsWith('image/')) cb(null, true);
    else cb(new Error('Only image files are allowed'));
  },
});

// POST /api/upload — save image and return its URL
router.post('/', upload.single('image'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No image provided' });
  try {
    const url = await getStore().saveImage(req.file.buffer, {
      originalName: req.file.originalname,
      mimeType: req.file.mimetype,
    });
    res.json({ url });
  } catch (err) {
    console.error('Image upload error:', err.message);
    res.status(500).json({ error: err.message || 'Upload failed' });
  }
});

module.exports = router;
