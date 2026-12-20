// Catalog Agent — Cloudflare Pages Function
// Takes what the admin pastes (a short note, price, image links) and asks
// Claude Sonnet 5 to write an SEO title + description, pick a category, and
// suggest availability/shipping. Runs server-side so ANTHROPIC_API_KEY never
// reaches the browser. The admin reviews the result before anything is saved.

interface Env {
  ANTHROPIC_API_KEY: string;
}

interface CatalogRequest {
  note?: string;          // the admin's brief description
  priceKES?: number;      // selling price the admin set
  imageUrls?: string[];   // image links (passed through, not invented)
  productLink?: string;   // optional source/reference link
  categories?: string[];  // existing categories to choose from
  availability?: string;  // admin's explicit choice: 'Available Locally' | 'Import on Order'
}

// The structured shape we force Claude to return.
const SAVE_PRODUCT_TOOL = {
  name: 'save_product',
  description: 'Return the finished, shop-ready product listing details.',
  input_schema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      name: {
        type: 'string',
        description: 'A clear, SEO-friendly product title (max ~70 chars). No ALL CAPS, no emoji.'
      },
      description: {
        type: 'string',
        description:
          'A persuasive, SEO-optimised product description of 2-4 short paragraphs. Highlight benefits, key specs, and that it is imported to Nairobi CBD. Plain text, no markdown headings.'
      },
      category: {
        type: 'string',
        description:
          'The single best-fit category. Prefer one from the provided existing categories; only propose a new clean one if none fit.'
      },
      shipping_duration: {
        type: 'string',
        description: 'A short delivery estimate that matches the stock status given: for in-stock items say something like "1-2 days" or "Same-day CBD pickup"; for import items say "2-3 weeks" (air) or similar.'
      },
      variation_type: {
        type: 'string',
        enum: ['Design', 'Color', 'Size', 'Bundle', 'Capacity'],
        description: 'If the note describes the item coming in multiple options, the kind of option it is. Omit if there are none.'
      },
      variations: {
        type: 'array',
        items: { type: 'string' },
        description: 'Names of the individual options/designs the note mentions (e.g. ["Floral", "Striped", "Plain"] or ["Red", "Blue"]). Empty array if the note does not mention any variants.'
      },
      seo_keywords: {
        type: 'array',
        items: { type: 'string' },
        description: '4-8 short search keywords a Kenyan buyer might type.'
      }
    },
    required: ['name', 'description', 'category', 'shipping_duration', 'variations', 'seo_keywords']
  }
} as const;

const SYSTEM_PROMPT = `You are the catalog copywriter for LegitGrinder Imports, a premium Kenyan import & sourcing business (phones, tech, tools, home goods) that ships from the USA and China to Nairobi CBD.

Write listings that are accurate, benefit-led, and optimised for search — the tone is premium but plain-spoken, aimed at Kenyan buyers. Use Kenyan English where natural. Never invent specs, prices, or claims you were not given; if the note is thin, keep the description honest and general rather than fabricating details. Prices are set by the admin — do not mention or change them.

If the note says the item comes in several designs, colors, sizes, or variants, list each option's name in "variations" and set "variation_type" accordingly — but only pull out variants the note actually states; do not invent them. If none are mentioned, return an empty "variations" array. Always call the save_product tool with your result.`;

// Both public by design — the anon key is a publishable key that already ships
// in the client bundle (same as notify-rider.ts and tax-advisor.ts).
const SUPABASE_URL = 'https://okfrcfgcnjkindwbquic.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_g_SRjmEZGw7RHs4Kz24eZQ_qXebmnZ0';

/** Only a signed-in admin may call this. Otherwise anyone could spend the API credit. */
const isAdmin = async (jwt: string): Promise<boolean> => {
  try {
    const me = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
      headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${jwt}` },
    });
    if (!me.ok) return false;
    const user = await me.json() as { id?: string };
    if (!user?.id) return false;
    const prof = await fetch(`${SUPABASE_URL}/rest/v1/profiles?id=eq.${user.id}&select=role`,
      { headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${jwt}` } });
    if (!prof.ok) return false;
    const rows = await prof.json() as Array<{ role?: string }>;
    return rows?.[0]?.role === 'admin';
  } catch {
    return false;
  }
};

export const onRequestPost: PagesFunction<Env> = async (context) => {
  try {
    const { request, env } = context;

    if (!env.ANTHROPIC_API_KEY) {
      return json({ error: 'Server misconfiguration: ANTHROPIC_API_KEY missing' }, 500);
    }

    const jwt = (request.headers.get('Authorization') || '').replace(/^Bearer /i, '').trim();
    if (!jwt || !(await isAdmin(jwt))) {
      return json({ error: 'Not authorised. Sign in to the dashboard as an admin and try again.' }, 401);
    }

    const body = (await request.json()) as CatalogRequest;
    const note = (body.note || '').trim();

    if (!note) {
      return json({ error: 'A short product note is required.' }, 400);
    }

    const categories = Array.isArray(body.categories) ? body.categories.filter(Boolean) : [];
    const imageCount = Array.isArray(body.imageUrls) ? body.imageUrls.length : 0;
    const isLocal = body.availability === 'Available Locally';
    const stockLine = isLocal
      ? 'Stock status: IN STOCK locally — held in Nairobi, ready for immediate M-Pesa purchase and CBD pickup/delivery. Write the description as available now.'
      : 'Stock status: IMPORT ON ORDER — sourced from abroad (USA/China) once ordered, not held in stock. Write the description as an imported/sourced item that arrives after ordering; do not imply it is in stock.';

    const userMessage =
      `Create a shop listing from these details:\n\n` +
      `Brief note / raw features from admin (extract the product name and key features from this): ${note}\n` +
      stockLine + '\n' +
      (body.priceKES ? `Selling price (already set, do not change): KES ${body.priceKES.toLocaleString()}\n` : '') +
      (body.productLink ? `Reference link: ${body.productLink}\n` : '') +
      `Number of product images provided: ${imageCount}\n` +
      (categories.length
        ? `\nExisting categories to choose from (pick the best fit): ${categories.join(', ')}`
        : '');

    const anthropicRes = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'x-api-key': env.ANTHROPIC_API_KEY,
        'anthropic-version': '2023-06-01',
        'content-type': 'application/json'
      },
      body: JSON.stringify({
        model: 'claude-sonnet-5',
        max_tokens: 1024,
        thinking: { type: 'disabled' },
        system: SYSTEM_PROMPT,
        tools: [SAVE_PRODUCT_TOOL],
        tool_choice: { type: 'tool', name: 'save_product' },
        messages: [{ role: 'user', content: userMessage }]
      })
    });

    const data = (await anthropicRes.json()) as any;

    if (!anthropicRes.ok) {
      console.error('Anthropic error:', data);
      return json({ error: data.error?.message || 'The catalog agent failed to respond.' }, 502);
    }

    const toolUse = Array.isArray(data.content)
      ? data.content.find((b: any) => b.type === 'tool_use' && b.name === 'save_product')
      : null;

    if (!toolUse) {
      return json({ error: 'The catalog agent did not return a listing. Please try again.' }, 502);
    }

    const out = toolUse.input || {};

    // Map the agent's snake_case output to the shop's Product field names.
    // Availability is the admin's explicit choice, not the agent's — echoed back for convenience.
    return json({
      product: {
        name: out.name || '',
        description: out.description || '',
        category: out.category || '',
        availability: isLocal ? 'Available Locally' : 'Import on Order',
        shippingDuration: out.shipping_duration || '',
        variationType: out.variation_type || 'Design',
        variations: Array.isArray(out.variations) ? out.variations.filter((v: any) => typeof v === 'string') : [],
        seoKeywords: Array.isArray(out.seo_keywords) ? out.seo_keywords : []
      }
    });
  } catch (err: any) {
    console.error('catalog-agent crash:', err);
    return json({ error: err.message || 'Unexpected error.' }, 500);
  }
};

function json(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}
