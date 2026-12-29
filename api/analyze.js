// Vercel serverless function. Keeps the Gemini API key on the server, so it is
// never sent to the browser. Set GEMINI_API_KEY in the Vercel project settings.
const MODEL = process.env.GEMINI_MODEL || 'gemini-3.6-flash';
const MAX_TEXT_LENGTH = 5000;

const STRING_LIST = { type: 'ARRAY', items: { type: 'STRING' } };
const RESPONSE_SCHEMA = {
    type: 'OBJECT',
    properties: {
        diagnosis: { type: 'STRING' },
        plant_health_details: { type: 'STRING' },
        soil_condition_assessment: { type: 'STRING' },
        recommendations_plant: STRING_LIST,
        recommendations_soil: STRING_LIST
    },
    required: ['diagnosis', 'plant_health_details', 'soil_condition_assessment', 'recommendations_plant', 'recommendations_soil']
};

function buildPrompt(text, hasAudio) {
    return `You are an expert agronomist and plant pathologist for Farm Buddy, the farmers-first digital advisory service. Analyze the following inputs: a user-provided text description, an image of a plant and its soil, and/or an audio recording describing the plant.
User's text input: "${text || 'No text description provided.'}"
User's audio input: ${hasAudio ? '[Audio provided]' : '[No audio provided]'}
Based on all available information (text, image, audio if present):
1. Provide a concise diagnosis of the plant's overall health.
2. Describe any specific details observed about the plant's condition.
3. Assess the visible or described soil condition.
4. Offer actionable recommendations to improve the plant's health (at least 2).
5. Offer actionable recommendations to improve the soil's condition (at least 2).
Please provide your response in the specified JSON format. Prioritize visual and audible evidence if provided. If an input is missing, state that in your assessment.`;
}

// Returns null when absent, undefined when present but not valid media.
function readMedia(value, kind) {
    if (!value) return null;
    const { mimeType, data } = value;
    if (typeof data !== 'string' || !data || typeof mimeType !== 'string' || !mimeType.startsWith(`${kind}/`)) return undefined;
    return { inlineData: { mimeType, data } };
}

module.exports = async (req, res) => {
    if (req.method !== 'POST') {
        res.setHeader('Allow', 'POST');
        return res.status(405).json({ error: 'Use POST.' });
    }

    let body;
    try {
        body = req.body; // Vercel parses JSON here and throws if it is malformed
    } catch {
        body = null;
    }
    if (!body || typeof body !== 'object') {
        return res.status(400).json({ error: 'Send a JSON body.' });
    }

    const text = typeof body.text === 'string' ? body.text.trim().slice(0, MAX_TEXT_LENGTH) : '';
    const image = readMedia(body.image, 'image');
    const audio = readMedia(body.audio, 'audio');
    if (image === undefined || audio === undefined) {
        return res.status(400).json({ error: 'The image or audio could not be read.' });
    }
    if (!text && !image && !audio) {
        return res.status(400).json({ error: 'Please provide text, an image, or record audio.' });
    }

    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
        console.error('GEMINI_API_KEY is not set.');
        return res.status(503).json({ error: 'Farm Buddy is not set up yet. Please try again later.' });
    }

    try {
        const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
            body: JSON.stringify({
                contents: [{ role: 'user', parts: [{ text: buildPrompt(text, Boolean(audio)) }, image, audio].filter(Boolean) }],
                generationConfig: { responseMimeType: 'application/json', responseSchema: RESPONSE_SCHEMA }
            })
        });
        const result = await response.json();
        if (!response.ok) {
            // Logged for the owner only; Google's message can describe the key or project.
            console.error('Gemini error', response.status, result?.error?.message);
            return res.status(502).json({ error: 'Farm Buddy could not analyze this right now. Please try again.' });
        }
        if (result.promptFeedback?.blockReason) {
            return res.status(422).json({ error: 'This input was blocked by the AI safety filter.' });
        }
        const answer = (result.candidates?.[0]?.content?.parts || []).filter(p => p.text && !p.thought).map(p => p.text).join('');
        return res.status(200).json(JSON.parse(answer));
    } catch (error) {
        console.error('Analysis failed:', error.message);
        return res.status(502).json({ error: 'Farm Buddy returned an unexpected response. Please try again.' });
    }
};
