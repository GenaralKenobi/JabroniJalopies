// What Claude is asked, and the shape of its answers. The wording and the three steps are the ones
// tested on real receipts in the receipt comparison (GenaralKenobi/receipt-model-test, compare.py).
// Change them there first and re-run the comparison, so accuracy is known before it reaches the app.

const MODEL = 'claude-sonnet-5-5';
const EFFORT = 'medium';

// One answer format for all three steps: with the same pages and format at the front of every
// request, the second and third steps read the pages from Claude's cache, which costs far less.
const STEP_SCHEMA = {
  "type": "object",
  "additionalProperties": false,
  "required": [
    "receipt",
    "candidates",
    "checks"
  ],
  "properties": {
    "receipt": {
      "anyOf": [
        {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "shop_name",
            "invoice_number",
            "date",
            "odometer",
            "vehicle",
            "line_items",
            "subtotal",
            "tax",
            "total",
            "services_performed"
          ],
          "properties": {
            "shop_name": {
              "anyOf": [
                {
                  "type": "string"
                },
                {
                  "type": "null"
                }
              ]
            },
            "invoice_number": {
              "anyOf": [
                {
                  "type": "string"
                },
                {
                  "type": "null"
                }
              ]
            },
            "date": {
              "anyOf": [
                {
                  "type": "string"
                },
                {
                  "type": "null"
                }
              ]
            },
            "odometer": {
              "anyOf": [
                {
                  "type": "integer"
                },
                {
                  "type": "null"
                }
              ]
            },
            "vehicle": {
              "anyOf": [
                {
                  "type": "string"
                },
                {
                  "type": "null"
                }
              ]
            },
            "line_items": {
              "type": "array",
              "items": {
                "type": "object",
                "additionalProperties": false,
                "required": [
                  "description",
                  "category",
                  "part_number",
                  "quantity",
                  "unit_price",
                  "amount"
                ],
                "properties": {
                  "description": {
                    "type": "string"
                  },
                  "category": {
                    "type": "string",
                    "enum": [
                      "part",
                      "labor",
                      "fee",
                      "discount",
                      "other"
                    ]
                  },
                  "part_number": {
                    "anyOf": [
                      {
                        "type": "string"
                      },
                      {
                        "type": "null"
                      }
                    ]
                  },
                  "quantity": {
                    "anyOf": [
                      {
                        "type": "number"
                      },
                      {
                        "type": "null"
                      }
                    ]
                  },
                  "unit_price": {
                    "anyOf": [
                      {
                        "type": "number"
                      },
                      {
                        "type": "null"
                      }
                    ]
                  },
                  "amount": {
                    "anyOf": [
                      {
                        "type": "number"
                      },
                      {
                        "type": "null"
                      }
                    ]
                  }
                }
              }
            },
            "subtotal": {
              "anyOf": [
                {
                  "type": "number"
                },
                {
                  "type": "null"
                }
              ]
            },
            "tax": {
              "anyOf": [
                {
                  "type": "number"
                },
                {
                  "type": "null"
                }
              ]
            },
            "total": {
              "anyOf": [
                {
                  "type": "number"
                },
                {
                  "type": "null"
                }
              ]
            },
            "services_performed": {
              "type": "array",
              "items": {
                "type": "string",
                "enum": [
                  "oilChange",
                  "tireRotation",
                  "brakes",
                  "airFilter",
                  "cabinFilter",
                  "battery",
                  "coolant",
                  "transmissionFluid",
                  "sparkPlugs",
                  "wipers",
                  "tires",
                  "alignment",
                  "inspection"
                ]
              }
            }
          }
        },
        {
          "type": "null"
        }
      ]
    },
    "candidates": {
      "type": "array",
      "items": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "lines",
          "amounts",
          "what",
          "evidence"
        ],
        "properties": {
          "lines": {
            "type": "array",
            "items": {
              "type": "integer"
            }
          },
          "amounts": {
            "type": "array",
            "items": {
              "type": "number"
            }
          },
          "what": {
            "type": "string"
          },
          "evidence": {
            "type": "string"
          }
        }
      }
    },
    "checks": {
      "type": "array",
      "items": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "candidate",
          "verdict",
          "reason",
          "evidence"
        ],
        "properties": {
          "candidate": {
            "type": "integer"
          },
          "verdict": {
            "type": "string",
            "enum": [
              "possible_double_charge",
              "explained"
            ]
          },
          "reason": {
            "type": "string"
          },
          "evidence": {
            "type": "string"
          }
        }
      }
    }
  }
};

const RECEIPT_SCHEMA = STEP_SCHEMA.properties.receipt.anyOf[0];
const REVIEW_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['candidates'],
  properties: { candidates: STEP_SCHEMA.properties.candidates },
};
const VERIFY_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['checks'],
  properties: { checks: STEP_SCHEMA.properties.checks },
};

const EXTRACT = `These are the page(s) of one vehicle or equipment service receipt or invoice. Extract it as JSON matching this schema:

{schema}

Rules:
- shop_name: the business that did the work.
- date: the service date as YYYY-MM-DD.
- odometer: the mileage written on the receipt as a whole number (mileage in, if both in and out are shown). For equipment with an hour meter instead, give the hours.
- vehicle: year, make and model as printed (or the VIN if that is all there is).
- line_items: every charged line, in order, across all pages. Include lines charged nothing (0.00 or N/C) with amount 0, such as free inspections, warranty or plan-covered work and parts, and donation round-ups. Leave out notes, estimates and recommendations that carry no price or N/C mark. On dealer repair orders where each job shows a labor price and part lines, list the job's labor as its own "labor" line and each part as a "part" line. If the totals box shows a charge (labor, shop supplies, misc charges) that the listed lines don't account for, add a line for the difference (shop supplies and misc as "fee"). category is "part" for parts, fluids and tires, "labor" for labor or service time, "fee" for shop supplies, disposal, environmental and similar fees, "discount" for coupons and discounts (negative amount), "other" otherwise. Do not list tax or totals as line items.
- amount: the line's extended price (quantity x unit price) as a plain number with no currency sign.
- subtotal: the total before tax (on dealer forms, "total charges"). tax: sales tax. total: the final amount due. All as printed; null if not printed.
- services_performed: each routine service from this list that was actually completed on this visit: oilChange (engine oil and filter changed), tireRotation, brakes (pads, rotors, shoes or brake fluid replaced), airFilter (engine air filter replaced), cabinFilter, battery (battery replaced), coolant (coolant flush), transmissionFluid, sparkPlugs, wipers, tires (new tires installed), alignment, inspection (state safety or emissions inspection only; a multi-point, courtesy or dealer inspection is not one). Count a service only when the receipt explicitly shows it was done, as its own line or in the technician's notes; a package that merely includes it, or says "if applicable", does not count by itself. Work covered by a plan or warranty (N/C) still counts. Work that was only recommended, priced, quoted or estimated does not, and an estimate document performs nothing. List each type once; an empty list if none apply.
- Use null for anything not on the receipt or not readable. Never guess.

Reply with the JSON object only.`;

const REVIEW = `These are the page(s) of one vehicle or equipment service receipt. Its charged lines were extracted as below, numbered from 0:

{lines}

Read the whole receipt, including package descriptions, technician notes and the cause and correction text, and list every place where the customer may have paid more than once for the same part, fluid, labor or work. For example: the same item on two lines; labor on one job that repeats work already charged on another job or inside a package; the same complaint diagnosed and charged twice; fluid, fuel or parts that a job says it includes and that are also charged separately; or a job billed in full when the receipt shows only part of it was done. Only lines with a nonzero amount matter.

Be inclusive: a later step checks each one, so list anything that looks like it could be a repeat. For each, give the line numbers involved, their amounts, what may have been paid twice, and the receipt text behind it, quoted. An empty list is fine if there is nothing.

Reply with JSON matching this schema:
{schema}`;

const VERIFY = `These are the page(s) of one vehicle or equipment service receipt. Its charged lines were extracted as below, numbered from 0:

{lines}

An earlier review listed these possible double charges, numbered from 0:

{candidates}

Check each one against the receipt itself. Reread the package terms, quantities, part numbers, technician notes and cause and correction text, and decide whether the receipt accounts for both charges. Mark it "explained" when the receipt shows the charges cover different things: for example a split quantity of the same part, parts for different sides or axles, a package that says that work is excluded or charged separately, or two different jobs. A shop supplies, misc, environmental, disposal or freight fee is a normal separate charge and is "explained" unless the receipt itself shows that exact item was also charged elsewhere; an unitemized fee alone is not a double charge. A service package price (such as an oil change or "The Works" that "includes lube, oil and filter") is the labor for that service; the oil, filter and other parts billed on their own lines are normal and "explained", not a double charge. Mark it "possible_double_charge" when nothing on the receipt shows the charges cover different things. Give a short reason and quote the receipt text that decides it. Return one check per candidate.

Reply with JSON matching this schema:
{schema}`;

// The fourth step has its own format, so the tested requests above stay exactly as they were.
const SERVICE_TYPES = RECEIPT_SCHEMA.properties.services_performed.items.enum;
const JOBS_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['jobs'],
  properties: {
    jobs: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false, required: ['title', 'services', 'lines'],
        properties: {
          title: { type: 'string' },
          services: { type: 'array', items: { type: 'string', enum: SERVICE_TYPES } },
          lines: { type: 'array', items: { type: 'integer' } },
        },
      },
    },
  },
};

const JOBS = `These are the page(s) of one vehicle or equipment service receipt. Its charged lines were extracted as below, numbered from 0:

{lines}

These routine services were done on this visit: {services}

Sort the lines into the separate jobs the shop did, so the truck's service history can show each job with its own cost.

- A job is one repair, service or inspection: its labor together with the parts, fluids and tires used for it. If the receipt groups its lines into jobs (A, B, C or 1, 2, 3), follow that grouping, but split a group that covers clearly separate work.
- List every job, including small ones and ones charged nothing. Donations, washes, and warranty or billing adjustments aren't jobs: leave their lines out.
- title: what was done, in a few plain words a truck owner would use, such as "Replaced water pump". No prices, part numbers, names or addresses. If the whole paper is only an estimate or quote, the work wasn't done, so start every title with "Estimate:", such as "Estimate: replace water pump".
- services: which of the routine services listed above this job did. Usually one or none. Use each service in one job only, and only services from that list.
- lines: the line numbers that belong to the job. Use each line once. Put a fee or discount with a job only if it's clearly for that job. Leave out fees and discounts for the whole visit, such as shop supplies and freight: they are shared between the jobs afterwards.
- Never guess at work the receipt doesn't show.

Reply with JSON matching this schema:
{schema}`;

const NOTES = {
  extract: 'Put the receipt under "receipt" and leave "candidates" and "checks" as empty lists.',
  review: 'Put them under "candidates"; set "receipt" to null and leave "checks" as an empty list.',
  verify: 'Put them under "checks"; set "receipt" to null and leave "candidates" as an empty list.',
};

/** Fills {name} placeholders in one pass, so text from a receipt is never treated as a placeholder. */
function fill(template, values) {
  return template.replace(/\{(\w+)\}/g, (whole, name) => (name in values ? values[name] : whole));
}

function numberedLines(receipt) {
  return (receipt.line_items ?? [])
    .map((it, i) => `${i}. ${it.description} | part ${it.part_number || '-'} | qty ${it.quantity} | ${it.amount}`)
    .join('\n');
}

const extractPrompt = () =>
  `${fill(EXTRACT, { schema: JSON.stringify(RECEIPT_SCHEMA, null, 1) })}\n\n${NOTES.extract}`;

const reviewPrompt = (receipt) =>
  `${fill(REVIEW, { lines: numberedLines(receipt), schema: JSON.stringify(REVIEW_SCHEMA, null, 1) })}\n\n${NOTES.review}`;

function verifyPrompt(receipt, candidates) {
  const listed = candidates
    .map((c, k) => `${k}. lines ${JSON.stringify(c.lines)} (${JSON.stringify(c.amounts)}): ${c.what} | receipt says: ${c.evidence}`)
    .join('\n');
  return `${fill(VERIFY, { lines: numberedLines(receipt), candidates: listed, schema: JSON.stringify(VERIFY_SCHEMA, null, 1) })}\n\n${NOTES.verify}`;
}

const jobsPrompt = (receipt) => fill(JOBS, {
  lines: numberedLines(receipt),
  services: (receipt.services_performed ?? []).join(', ') || 'none',
  schema: JSON.stringify(JOBS_SCHEMA, null, 1),
});

module.exports = { MODEL, EFFORT, STEP_SCHEMA, JOBS_SCHEMA, jobsPrompt, extractPrompt, reviewPrompt, verifyPrompt };
