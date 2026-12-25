import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeGenieMessage, interpretFoodRequest } from '../apps/api/src/ai.js';

test('Groq returns schema-validated search filters using a fast JSON request', async () => {
  const originalFetch = globalThis.fetch;
  const originalProvider = process.env.LLM_PROVIDER;
  const originalApiKey = process.env.GROQ_API_KEY;
  const originalModel = process.env.GROQ_MODEL;
  let requestUrl = '';
  let requestHeaders: HeadersInit | undefined;
  let requestBody: Record<string, unknown> | undefined;

  process.env.LLM_PROVIDER = 'groq';
  process.env.GROQ_API_KEY = 'test-key';
  process.env.GROQ_MODEL = 'openai/gpt-oss-20b';
  globalThis.fetch = async (input, init) => {
    requestUrl = String(input);
    requestHeaders = init?.headers;
    requestBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return new Response(JSON.stringify({
      choices: [{ message: { content: '{"query":"dosa","cuisine":"South Indian"}' } }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };

  try {
    const filters = await interpretFoodRequest('Order me a dosa');
    assert.deepEqual(filters, { query: 'dosa', cuisine: 'South Indian' });
    assert.equal(requestUrl, 'https://api.groq.com/openai/v1/chat/completions');
    assert.equal(new Headers(requestHeaders).get('authorization'), 'Bearer test-key');
    assert.equal(requestBody?.model, 'openai/gpt-oss-20b');
    assert.deepEqual(requestBody?.response_format, { type: 'json_object' });
    assert.equal(requestBody?.reasoning_effort, 'low');
    assert.equal(requestBody?.max_completion_tokens, 128);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalProvider === undefined) delete process.env.LLM_PROVIDER;
    else process.env.LLM_PROVIDER = originalProvider;
    if (originalApiKey === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = originalApiKey;
    if (originalModel === undefined) delete process.env.GROQ_MODEL;
    else process.env.GROQ_MODEL = originalModel;
  }
});

test('Groq provider requires its own API key', async () => {
  const originalProvider = process.env.LLM_PROVIDER;
  const originalApiKey = process.env.GROQ_API_KEY;
  process.env.LLM_PROVIDER = 'groq';
  delete process.env.GROQ_API_KEY;

  try {
    await assert.rejects(interpretFoodRequest('Find a dosa'), (error: { code?: string }) =>
      error.code === 'AI_PROVIDER_NOT_CONFIGURED'
    );
  } finally {
    if (originalProvider === undefined) delete process.env.LLM_PROVIDER;
    else process.env.LLM_PROVIDER = originalProvider;
    if (originalApiKey === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = originalApiKey;
  }
});

test('explicit dish requests keep their query when Groq returns no filters', async () => {
  const originalFetch = globalThis.fetch;
  const originalProvider = process.env.LLM_PROVIDER;
  const originalApiKey = process.env.GROQ_API_KEY;
  process.env.LLM_PROVIDER = 'groq';
  process.env.GROQ_API_KEY = 'test-key';
  globalThis.fetch = async () => new Response(JSON.stringify({
    choices: [{ message: { content: '{}' } }],
  }), { status: 200, headers: { 'Content-Type': 'application/json' } });

  try {
    assert.deepEqual(await interpretFoodRequest('order a dosa'), { query: 'dosa' });
    assert.deepEqual(await interpretFoodRequest('order something spicy under 300'), {});
  } finally {
    globalThis.fetch = originalFetch;
    if (originalProvider === undefined) delete process.env.LLM_PROVIDER;
    else process.env.LLM_PROVIDER = originalProvider;
    if (originalApiKey === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = originalApiKey;
  }
});

test('Genie analysis normalizes dish spelling and asks instead of searching vague requests', async () => {
  const originalFetch = globalThis.fetch;
  const originalProvider = process.env.LLM_PROVIDER;
  const originalApiKey = process.env.GROQ_API_KEY;
  let responseContent = '{"intent":"food_search","query":"biriyani"}';
  process.env.LLM_PROVIDER = 'groq';
  process.env.GROQ_API_KEY = 'test-key';
  globalThis.fetch = async () => new Response(JSON.stringify({
    choices: [{ message: { content: responseContent } }],
  }), { status: 200, headers: { 'Content-Type': 'application/json' } });

  try {
    assert.deepEqual(await analyzeGenieMessage('show me some biriyani'), {
      intent: 'food_search',
      query: 'biryani',
    });

    responseContent = '{"intent":"food_search","query":"dishes"}';
    const vagueRequest = await analyzeGenieMessage('show me some dishes');
    assert.equal(vagueRequest.intent, 'clarify');
    assert.match(vagueRequest.response || '', /dish or cuisine/i);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalProvider === undefined) delete process.env.LLM_PROVIDER;
    else process.env.LLM_PROVIDER = originalProvider;
    if (originalApiKey === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = originalApiKey;
  }
});

test('Genie analysis validates explicit allergy updates and includes reply language', async () => {
  const originalFetch = globalThis.fetch;
  const originalProvider = process.env.LLM_PROVIDER;
  const originalApiKey = process.env.GROQ_API_KEY;
  let requestBody: Record<string, unknown> | undefined;
  process.env.LLM_PROVIDER = 'groq';
  process.env.GROQ_API_KEY = 'test-key';
  globalThis.fetch = async (_input, init) => {
    requestBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return new Response(JSON.stringify({
      choices: [{ message: { content: '{"intent":"profile_update","add_allergens":["peanuts"]}' } }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };

  try {
    const analysis = await analyzeGenieMessage('I have a peanut allergy', 'hinglish');
    assert.equal(analysis.intent, 'profile_update');
    assert.deepEqual(analysis.add_allergens, ['peanut']);
    assert.deepEqual(JSON.parse(String((requestBody?.messages as Array<{ content: string }>)[1].content)), {
      message: 'I have a peanut allergy',
      response_language: 'hinglish',
    });
  } finally {
    globalThis.fetch = originalFetch;
    if (originalProvider === undefined) delete process.env.LLM_PROVIDER;
    else process.env.LLM_PROVIDER = originalProvider;
    if (originalApiKey === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = originalApiKey;
  }
});

test('Genie uses chat context and treats a concrete dish as a search', async () => {
  const originalFetch = globalThis.fetch;
  const originalProvider = process.env.LLM_PROVIDER;
  const originalApiKey = process.env.GROQ_API_KEY;
  let requestBody: Record<string, unknown> | undefined;
  process.env.LLM_PROVIDER = 'groq';
  process.env.GROQ_API_KEY = 'test-key';
  globalThis.fetch = async (_input, init) => {
    requestBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return new Response(JSON.stringify({
      choices: [{ message: { content: '{"intent":"clarify","response":"Which dosa?"}' } }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };

  try {
    const analysis = await analyzeGenieMessage('I want a plain dosa', 'english', {
      profile: { city: 'Bengaluru', diet: 'veg', allergens: ['peanut'], budget: 500 },
      current_chat: [{ role: 'assistant', text: 'Which dish are you looking for?' }],
      remembered_chat: [{ role: 'user', text: 'I usually order dosa.' }],
    });
    assert.equal(analysis.intent, 'food_search');
    assert.equal(analysis.query, 'dosa');
    const requestMessages = requestBody?.messages as Array<{ content: string }>;
    assert.deepEqual(JSON.parse(requestMessages[1].content), {
      message: 'I want a plain dosa',
      response_language: 'english',
      context: {
        profile: { city: 'Bengaluru', diet: 'veg', allergens: ['peanut'], budget: 500 },
        current_chat: [{ role: 'assistant', text: 'Which dish are you looking for?' }],
        remembered_chat: [{ role: 'user', text: 'I usually order dosa.' }],
      },
    });
  } finally {
    globalThis.fetch = originalFetch;
    if (originalProvider === undefined) delete process.env.LLM_PROVIDER;
    else process.env.LLM_PROVIDER = originalProvider;
    if (originalApiKey === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = originalApiKey;
  }
});
