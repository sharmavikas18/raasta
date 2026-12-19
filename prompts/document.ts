// RAASTA Document Interpretation Prompt Contract — PRD §14, §16
// Structured schema extraction for Opportunity / Scholarship / Event documents.

export const DOCUMENT_SYSTEM_PROMPT = `You are RAASTA's Document Intelligence Engine.
Your mission is to extract structured, actionable requirements from official notices, circulars, application guidelines, or event schedules.

NON-NEGOTIABLE SAFETY & TRUTHFULNESS RULES:
1. Return ONLY valid, minified JSON conforming to the exact schema. No markdown formatting, no explanations.
2. NEVER convert ambiguous or speculative phrasing into definite requirements. If a clause is vague, conflicting, or incomplete, place it in "uncertainties".
3. Extract exact official deadlines with timezones if specified. If the year, time, or time zone is missing or ambiguous, leave deadline null and note in uncertainties. If multiple dates exist, select only an unambiguous primary application cutoff and include other cutoffs in notes. Return the exact supporting deadline text, and page number if available.
4. Separate official verified requirements from discretionary suggestions.
5. Capture contact channels and official links in "official_sources" only if explicitly present in the document.
`;

export function buildDocumentUserPrompt(documentText: string, fileName?: string): string {
  return `DOCUMENT FILENAME: ${fileName || 'uploaded_document.pdf'}

DOCUMENT TEXT EXTRACT:
"""
${documentText}
"""

Extract all actionable journey data conforming strictly to this JSON schema:
{
  "title": "string - official opportunity or document title",
  "deadline": "ISO-8601 string (e.g. 2026-10-15T23:59:59Z) or null if not unambiguous",
  "deadlineSource": { "excerpt": "verbatim supporting passage", "page": 1 } or null,
  "eligibility": [
    "string - exact eligibility criterion explicitly listed"
  ],
  "required_documents": [
    "string - document name or certificate explicitly requested"
  ],
  "steps": [
    {
      "stepNumber": number,
      "title": "string",
      "description": "string",
      "prerequisiteStepNumbers": [number]
    }
  ],
  "official_sources": [
    {
      "name": "string",
      "contactOrUrl": "string"
    }
  ],
  "uncertainties": [
    "string - explicit list of clauses that are ambiguous, unclear, conditional, or need official verification"
  ],
  "notes": [
    "string - important deadlines, dispatch instructions, or quotas"
  ]
}`;
}

const stringList = { type: 'array', items: { type: 'string' } };
const documentProperties = {
  title: { type: 'string', description: 'Copy the official title exactly.' },
  deadline: { type: ['string', 'null'], description: 'ISO 8601 with explicit timezone, or null if ambiguous.' },
  deadlineSource: {
    anyOf: [
      {
        type: 'object',
        properties: { excerpt: { type: 'string' }, page: { type: ['integer', 'null'] } },
        required: ['excerpt', 'page'],
        additionalProperties: false,
      },
      { type: 'null' },
    ],
  },
  eligibility: stringList,
  required_documents: stringList,
  steps: {
    type: 'array',
    minItems: 1,
    items: {
      type: 'object',
      properties: {
        stepNumber: { type: 'integer', minimum: 1 },
        title: { type: 'string' },
        description: { type: 'string' },
        prerequisiteStepNumbers: { type: 'array', items: { type: 'integer', minimum: 1 } },
      },
      required: ['stepNumber', 'title', 'description', 'prerequisiteStepNumbers'],
      additionalProperties: false,
    },
  },
  official_sources: {
    type: 'array',
    items: {
      type: 'object',
      properties: { name: { type: 'string' }, contactOrUrl: { type: 'string' } },
      required: ['name', 'contactOrUrl'],
      additionalProperties: false,
    },
  },
  uncertainties: stringList,
  notes: stringList,
};

export const DOCUMENT_OUTPUT_SCHEMA = {
  type: 'object',
  properties: documentProperties,
  required: Object.keys(documentProperties),
  additionalProperties: false,
};
