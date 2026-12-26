"use strict";

// Asks Google's Gemini one question and gives back its JSON answer. The client,
// model, region and retry rules stay in here.

const { PredictionServiceClient } = require("@google-cloud/aiplatform").v1;

// Google retires models about a year after release: this one no sooner than
// September 2, 2027.
const MODEL = "gemini-3.8-flash";
// Photos are read in the United States, like the site's other Google AI
const LOCATION = "us";
const API_ENDPOINT = "aiplatform.us.rep.googleapis.com";

/**
 * @param {Object} options  projectId and credentials of the Google account
 * @returns {(question: {instructions:string, schema:Object, parts:Array, tryMs:number, tries:number}) =>
 *   Promise<{reply:Object, usage:Object}>}
 *   Throws on anything short of a complete answer. usage is Google's token count.
 */
function createGemini({ projectId, client, ...clientOptions }) {
  client ??= new PredictionServiceClient({ apiEndpoint: API_ENDPOINT, projectId, ...clientOptions });

  return async function askGemini({ instructions, schema, parts, tryMs, tries }) {
    // Left to itself, the package crashes the whole server when the sign-in details are bad
    await client.initialize();
    const [response] = await client.generateContent({
      model: `projects/${projectId}/locations/${LOCATION}/publishers/google/models/${MODEL}`,
      systemInstruction: { parts: [{ text: instructions }] },
      generationConfig: { responseMimeType: "application/json", responseSchema: schema },
      contents: [{ role: "user", parts }],
    }, {
      // Tried again only when Google is slow (4), busy (8) or down (14). maxRetries counts the first try too.
      retry: {
        retryCodes: [4, 8, 14],
        backoffSettings: { initialRetryDelayMillis: 1000, retryDelayMultiplier: 4, maxRetryDelayMillis: 10_000, initialRpcTimeoutMillis: tryMs, rpcTimeoutMultiplier: 1, maxRpcTimeoutMillis: tryMs, maxRetries: tries },
      },
    });
    // A declined or cut-off reply can still hold text, so this comes before reading it
    const candidate = response.candidates?.[0];
    if (candidate?.finishReason !== "STOP") throw new Error(`The AI stopped early: ${candidate?.finishReason ?? response.promptFeedback?.blockReason ?? "no answer"}`);
    const text = candidate.content.parts.filter((part) => !part.thought).map((part) => part.text ?? "").join("");
    return { reply: JSON.parse(text), usage: response.usageMetadata };
  };
}

module.exports = { createGemini };
