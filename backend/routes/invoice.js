const express = require('express');
const router = express.Router();
const db = require('../sheets/sheetsClient');

// Helper: Query Google API to get models authorized for this key
async function getAvailableModels(apiKey) {
  try {
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${apiKey}`, {
      headers: { 'x-goog-api-key': apiKey }
    });
    if (!r.ok) {
      const errText = await r.text();
      console.warn(`[invoice] ListModels error [${r.status}]:`, errText);
      return [];
    }
    const data = await r.json();
    return (data.models || [])
      .filter(m => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent'))
      .map(m => m.name.replace(/^models\//, ''));
  } catch (e) {
    console.warn('[invoice] Failed to fetch available models:', e.message);
    return [];
  }
}

// GET /api/invoice/models - list available Gemini models (debug)
router.get('/models', async (req, res) => {
  try {
    const rawKey = process.env.GEMINI_API_KEY;
    if (!rawKey) return res.status(400).json({ error: 'GEMINI_API_KEY not set' });
    const apiKey = rawKey.trim().replace(/^["']|["']$/g, '');

    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?pageSize=50&key=${apiKey}`, {
      headers: { 'x-goog-api-key': apiKey }
    });
    const data = await r.json();
    if (!r.ok) {
      return res.status(r.status).json({
        error: data.error?.message || `Failed to list models [${r.status}]`,
        details: data
      });
    }
    const names = (data.models || []).map(m => m.name);
    res.json({ count: names.length, models: names });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

const enforceQuota = require('../middleware/quotaEnforcer');

// POST /api/invoice/scan - scan supplier invoice with Gemini Vision
// Uses v1beta REST API with dynamic model discovery and fallback
router.post('/scan', enforceQuota, async (req, res) => {
  try {
    const { image, mimeType } = req.body;
    if (!image) return res.status(400).json({ error: 'No image provided' });
    const allowedMime = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'];
    if (mimeType && !allowedMime.includes(String(mimeType).toLowerCase())) {
      return res.status(400).json({ error: 'Unsupported image type. Please upload a JPG, PNG or WebP photo of the invoice.' });
    }
    if (typeof image !== 'string' || image.length > 14 * 1024 * 1024) {
      return res.status(400).json({ error: 'Image is too large. Please upload a photo under 10 MB.' });
    }
    if (!process.env.GEMINI_API_KEY) return res.status(400).json({ error: 'GEMINI_API_KEY not configured' });

    const apiKey = process.env.GEMINI_API_KEY.trim().replace(/^["']|["']$/g, '');

    // Discover models authorized for this key
    const discovered = await getAvailableModels(apiKey);
    let candidateModels = [];

    if (process.env.GEMINI_MODEL) {
      candidateModels.push(process.env.GEMINI_MODEL.trim().replace(/^models\//, ''));
    }

    // Top verified multimodal models currently active in Google Generative AI
    const verifiedWorkingModels = [
      'gemini-1.5-flash',
      'gemini-1.5-flash-8b',
      'gemini-2.0-flash',
      'gemini-flash-latest',
      'gemini-1.5-pro',
      'gemini-pro-latest'
    ];
    for (const m of verifiedWorkingModels) {
      if (!candidateModels.includes(m)) candidateModels.push(m);
    }

    if (discovered.length > 0) {
      // Exclude audio/TTS/non-vision models
      const validDiscovered = discovered.filter(m => {
        const lower = m.toLowerCase();
        return !lower.includes('tts') &&
               !lower.includes('transcribe') &&
               !lower.includes('clip') &&
               !lower.includes('lyria') &&
               !lower.includes('robotics') &&
               !lower.includes('gemma') &&
               !lower.includes('computer-use');
      });
      for (const m of validDiscovered) {
        if (!candidateModels.includes(m)) candidateModels.push(m);
      }
    }

    const prompt = `This is a purchase invoice for a bakery/food business.
Extract ALL line items and return ONLY a valid JSON array.
Format each item as: {"name": "...", "quantity": 0, "unit": "...", "packSize": 0, "packUnit": "...", "unitPrice": 0, "totalPrice": 0}
Rules:
- "name" is the product name WITHOUT its pack size or weight. Example: for "Amul Butter Unsalted 500g" return name "Amul Butter Unsalted", packSize 500, packUnit "g".
- "quantity" is how many packs/items were bought. "packSize" is the size of ONE pack and "packUnit" is that size's unit (one of: g, kg, ml, litre, piece).
- If an item is sold loose by weight or volume (e.g. 2 kg of sugar), set packSize to 1 and packUnit to that weight/volume unit, with "quantity" as the amount bought.
- If no pack size is printed or none applies, set packSize to 1 and packUnit to "piece".
- "unitPrice" is the price of ONE pack/item. If unit is missing, infer from context (kg, g, litre, ml, piece, packet, box).
Return ONLY the JSON array with no explanation, no markdown, no extra text.`;

    const body = {
      contents: [{
        parts: [
          { inlineData: { mimeType: mimeType || 'image/jpeg', data: image } },
          { text: prompt }
        ]
      }]
    };

    let lastError = null;
    let scanSuccess = false;
    let items = [];

    for (const model of candidateModels) {
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;

      try {
        const response = await fetch(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': apiKey
          },
          body: JSON.stringify(body)
        });

        if (!response.ok) {
          const errText = await response.text();
          let cleanMessage = `Gemini API error [${response.status}]`;
          try {
            const errObj = JSON.parse(errText);
            if (errObj.error?.message) {
              cleanMessage = errObj.error.message;
            }
          } catch (_) {
            cleanMessage = errText || cleanMessage;
          }

          // If model is retired (404), deprecated, modality not supported (400),
          // OR experiencing high demand / capacity spikes (503 / 429), fall back to next model!
          const isCapacityOrTransient =
            response.status === 503 ||
            response.status === 429 ||
            cleanMessage.toLowerCase().includes('high demand') ||
            cleanMessage.toLowerCase().includes('overloaded') ||
            cleanMessage.toLowerCase().includes('temporarily') ||
            cleanMessage.toLowerCase().includes('resource_exhausted');

          const isModelIncompatible =
            response.status === 404 ||
            cleanMessage.includes('modality') ||
            cleanMessage.includes('no longer available');

          if (isModelIncompatible || isCapacityOrTransient) {
            console.warn(`[invoice scan] Model '${model}' failed (${response.status}: ${cleanMessage}). Falling back to next candidate model...`);
            lastError = new Error(cleanMessage);
            continue;
          }

          // For permanent auth/client errors (e.g. invalid API key 403), stop retrying
          throw new Error(cleanMessage);
        }

        const data = await response.json();
        let text = data.candidates?.[0]?.content?.parts?.[0]?.text || '[]';
        text = text.replace(/```json\n?|\n?```/g, '').trim();

        try {
          items = JSON.parse(text);
        } catch (e) {
          const match = text.match(/\[[\s\S]*\]/);
          if (match) {
            try { items = JSON.parse(match[0]); } catch (_) { items = []; }
          } else {
            items = [];
          }
        }

        if (!Array.isArray(items)) {
          if (items && Array.isArray(items.items)) {
            items = items.items;
          } else {
            items = [];
          }
        }

        scanSuccess = true;
        break;
      } catch (err) {
        lastError = err;
        const msg = err.message || '';
        // If error is 404, high demand, or fetch network error, continue fallback
        if (msg.includes('404') || msg.toLowerCase().includes('high demand') || msg.toLowerCase().includes('overloaded') || msg.includes('503') || msg.includes('429')) {
          continue;
        }
        throw err;
      }
    }

    if (!scanSuccess) {
      throw lastError || new Error('All candidate Gemini models failed to process the invoice.');
    }

    const employeeName = db.actorFromReq(req).name;
    const employeeEmail = db.actorFromReq(req).email;
    await db.addLog('SCAN_INVOICE', `${items.length} items detected`, employeeName, employeeEmail, 'SupplierInvoice', '');

    res.json({ items, count: items.length });
  } catch (err) {
    console.error('[invoice] scan:', err.message);
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
