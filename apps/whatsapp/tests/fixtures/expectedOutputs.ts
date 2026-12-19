// Recorded from the Python WhatsApp service before it was deleted at the 2026-12-19 cutover
// (legacy/whatsapp, issue #358). It is now the regression contract: these are the values users
// actually saw, so a change to a notice text, a time format or the webhook parser has to be
// deliberate. Nothing regenerates this file; edit it by hand and say why in the commit.
//
// The formatter, splitter and thread-title cases were dropped with the Python code they described:
// formatting moved into the model prompt and splitting is a different algorithm, so those cases
// had no TypeScript counterpart left to check.

/** [input, what the Python service produced]. Mutable tuples, because Vitest's it.each does not accept readonly ones. */
type Cases = Array<[input: string, expected: string]>;

export const FIXED_NOW_UNIX = 1794312000;

export interface ParserCase {
  name: string;
  replyByPhone: boolean;
  payload: unknown;
  expected: Record<string, unknown>;
}

export const DIRECTION_CASES: Cases = [
  [
    "hello",
    "ltr"
  ],
  [
    "\u0645\u0631\u062d\u0628\u0627",
    "rtl"
  ],
  [
    "ab \u0645\u0631\u062d\u0628\u0627",
    "rtl"
  ],
  [
    "\u0645\u0631\u062d\u0628\u0627 a",
    "rtl"
  ],
  [
    "  ",
    "ltr"
  ],
  [
    "12345",
    "ltr"
  ],
  [
    "\u0645\u0645\u0645aaaaaaa",
    "ltr"
  ],
  [
    "\u0645\u0645\u0645\u0645aaaaaa",
    "rtl"
  ],
  [
    "\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "rtl"
  ],
  [
    "\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "ltr"
  ],
  [
    "\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645\u0645aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "ltr"
  ],
  [
    "\ufb50\ufb51 test",
    "ltr"
  ],
  [
    "\u0750\u0751\u0752 x",
    "rtl"
  ],
  [
    "\u08a0\u08a1 x",
    "rtl"
  ],
  [
    "\u0645\u0631\u062d\u0628\ud83d\ude00\ud83d\ude00\ud83d\ude00\ud83d\ude00\ud83d\ude00\ud83d\ude00\ud83d\ude00\ud83d\ude00",
    "rtl"
  ],
  [
    "\u0645\u0631\u062d\u0628\ud83d\ude00\ud83d\ude00\ud83d\ude00\ud83d\ude00\ud83d\ude00\ud83d\ude00\ud83d\ude00\ud83d\ude00\ud83d\ude00\ud83d\ude00\ud83d\ude00\ud83d\ude00",
    "ltr"
  ]
];

export const REPR_CASES: Array<[value: unknown, python: string]> = [
  [
    "plain",
    "'plain'"
  ],
  [
    "it's",
    "\"it's\""
  ],
  [
    "say \"hi\"",
    "'say \"hi\"'"
  ],
  [
    "it's \"both\"",
    "'it\\'s \"both\"'"
  ],
  [
    "line\nbreak",
    "'line\\nbreak'"
  ],
  [
    "tab\there",
    "'tab\\there'"
  ],
  [
    "back\\slash",
    "'back\\\\slash'"
  ],
  [
    "",
    "''"
  ],
  [
    " ",
    "' '"
  ],
  [
    "carriage\rreturn",
    "'carriage\\rreturn'"
  ],
  [
    "\u00e9 accent",
    "'\u00e9 accent'"
  ],
  [
    "\u0645\u0631\u062d\u0628\u0627",
    "'\u0645\u0631\u062d\u0628\u0627'"
  ],
  [
    "\ud83d\ude00 emoji",
    "'\ud83d\ude00 emoji'"
  ],
  [
    "nul\u0000byte",
    "'nul\\x00byte'"
  ],
  [
    "del\u007fchar",
    "'del\\x7fchar'"
  ],
  [
    "zero\u200bwidth",
    "'zero\\u200bwidth'"
  ],
  [
    "no\u00a0break space",
    "'no\\xa0break space'"
  ],
  [
    "line\u2028separator",
    "'line\\u2028separator'"
  ],
  [
    131030,
    "131030"
  ],
  [
    -5,
    "-5"
  ],
  [
    0,
    "0"
  ],
  [
    1.5,
    "1.5"
  ],
  [
    true,
    "True"
  ],
  [
    false,
    "False"
  ],
  [
    null,
    "None"
  ],
  [
    [],
    "[]"
  ],
  [
    [
      "a",
      "b"
    ],
    "['a', 'b']"
  ],
  [
    [
      "it's",
      1,
      null
    ],
    "[\"it's\", 1, None]"
  ],
  [
    {},
    "{}"
  ],
  [
    {
      "k": "v"
    },
    "{'k': 'v'}"
  ],
  [
    {
      "a": [
        1,
        "x"
      ],
      "it's": {
        "n": null
      }
    },
    "{'a': [1, 'x'], \"it's\": {'n': None}}"
  ]
];

export const TIME_DELTA_CASES: Array<[seconds: number, formatted: string]> = [
  [
    0,
    "0.0 seconds"
  ],
  [
    0.04,
    "0.0 seconds"
  ],
  [
    0.05,
    "0.1 seconds"
  ],
  [
    0.25,
    "0.2 seconds"
  ],
  [
    1,
    "1.0 seconds"
  ],
  [
    5.25,
    "5.2 seconds"
  ],
  [
    5.35,
    "5.3 seconds"
  ],
  [
    59.94,
    "59.9 seconds"
  ],
  [
    59.95,
    "60.0 seconds"
  ],
  [
    59.99,
    "60.0 seconds"
  ],
  [
    60,
    "1.0 minutes"
  ],
  [
    61.5,
    "1.0 minutes"
  ],
  [
    90,
    "1.5 minutes"
  ],
  [
    3599,
    "60.0 minutes"
  ],
  [
    3599.99,
    "60.0 minutes"
  ],
  [
    3600,
    "1.0 hours"
  ],
  [
    5400,
    "1.5 hours"
  ],
  [
    86399,
    "24.0 hours"
  ],
  [
    86400,
    "1.0 days"
  ],
  [
    129600,
    "1.5 days"
  ],
  [
    1000000000.0,
    "11574.1 days"
  ]
];

export const MESSAGE_AGE_CASES: Array<[secondsAgo: number | null, unixTime: number | null, tooOld: boolean]> = [
  [
    null,
    null,
    false
  ],
  [
    0,
    1794312000,
    false
  ],
  [
    100,
    1794311900,
    false
  ],
  [
    86399,
    1794225601,
    false
  ],
  [
    86400,
    1794225600,
    false
  ],
  [
    86401,
    1794225599,
    true
  ],
  [
    -3600,
    1794315600,
    false
  ]
];

export const RATE_LIMITED_NOTICE_CASES: Array<[retryAfterSeconds: number, notice: string]> = [
  [
    -5,
    "You are sending messages too quickly. Please try again in about 1 minute."
  ],
  [
    0,
    "You are sending messages too quickly. Please try again in about 1 minute."
  ],
  [
    1,
    "You are sending messages too quickly. Please try again in about 1 minute."
  ],
  [
    59,
    "You are sending messages too quickly. Please try again in about 1 minute."
  ],
  [
    60,
    "You are sending messages too quickly. Please try again in about 1 minute."
  ],
  [
    61,
    "You are sending messages too quickly. Please try again in about 2 minutes."
  ],
  [
    119,
    "You are sending messages too quickly. Please try again in about 2 minutes."
  ],
  [
    120,
    "You are sending messages too quickly. Please try again in about 2 minutes."
  ],
  [
    121,
    "You are sending messages too quickly. Please try again in about 3 minutes."
  ],
  [
    300,
    "You are sending messages too quickly. Please try again in about 5 minutes."
  ],
  [
    899,
    "You are sending messages too quickly. Please try again in about 15 minutes."
  ],
  [
    900,
    "You are sending messages too quickly. Please try again in about 15 minutes."
  ],
  [
    3599,
    "You are sending messages too quickly. Please try again in about 60 minutes."
  ],
  [
    3600,
    "You are sending messages too quickly. Please try again in about 60 minutes."
  ],
  [
    86400,
    "You are sending messages too quickly. Please try again in about 1440 minutes."
  ]
];

export const UNSUPPORTED_NOTICE_CASES: Array<[messageType: string, sent: string[]]> = [
  [
    "image",
    [
      "Sorry, I can't process images yet. Please send me a text message."
    ]
  ],
  [
    "audio",
    [
      "Sorry, I can't process audios yet. Please send me a text message."
    ]
  ],
  [
    "video",
    [
      "Sorry, I can't process videos yet. Please send me a text message."
    ]
  ],
  [
    "sticker",
    [
      "Sorry, I can't process stickers yet. Please send me a text message."
    ]
  ],
  [
    "document",
    [
      "Sorry, I can't process documents yet. Please send me a text message."
    ]
  ],
  [
    "location",
    [
      "Sorry, I can't process locations yet. Please send me a text message."
    ]
  ],
  [
    "contacts",
    [
      "Sorry, I can't process contacts yet. Please send me a text message."
    ]
  ],
  [
    "reaction",
    [
      "Sorry, I can't process reactions yet. Please send me a text message."
    ]
  ],
  [
    "interactive",
    [
      "Sorry, I can't process interactives yet. Please send me a text message."
    ]
  ],
  [
    "button",
    [
      "Sorry, I can't process buttons yet. Please send me a text message."
    ]
  ],
  [
    "order",
    [
      "Sorry, I can't process orders yet. Please send me a text message."
    ]
  ],
  [
    "system",
    [
      "Sorry, I can't process systems yet. Please send me a text message."
    ]
  ],
  [
    "errors",
    [
      "Sorry, I can't process errors yet. Please send me a text message."
    ]
  ],
  [
    "unsupported",
    [
      "Sorry, I can't process this media type yet. Please send me a text message."
    ]
  ],
  [
    "images",
    [
      "Sorry, I can't process images yet. Please send me a text message."
    ]
  ],
  [
    "text",
    [
      "Sorry, I can't process texts yet. Please send me a text message."
    ]
  ],
  [
    "s",
    [
      "Sorry, I can't process s yet. Please send me a text message."
    ]
  ],
  [
    "Image",
    [
      "Sorry, I can't process Images yet. Please send me a text message."
    ]
  ],
  [
    "",
    []
  ]
];

export const PARSER_CASES: ParserCase[] = [
  {
    "name": "text message",
    "replyByPhone": false,
    "payload": {
      "object": "whatsapp_business_account",
      "entry": [
        {
          "changes": [
            {
              "value": {
                "metadata": {
                  "phone_number_id": "123456789",
                  "display_phone_number": "+1234567890"
                },
                "messages": [
                  {
                    "from_user_id": "US.13491208655302741918",
                    "id": "wamid.TEST",
                    "timestamp": "1700000000",
                    "type": "text",
                    "text": {
                      "body": "hello"
                    }
                  }
                ]
              }
            }
          ]
        }
      ]
    },
    "expected": {
      "kind": "message",
      "bsuid": "US.13491208655302741918",
      "messageType": "text",
      "messageBody": {
        "body": "hello"
      },
      "messageId": "wamid.TEST",
      "messageUnixTime": 1700000000,
      "senderPhone": null
    }
  },
  {
    "name": "sender phone ignored when replies by phone are off",
    "replyByPhone": false,
    "payload": {
      "object": "whatsapp_business_account",
      "entry": [
        {
          "changes": [
            {
              "value": {
                "metadata": {
                  "phone_number_id": "123456789",
                  "display_phone_number": "+1234567890"
                },
                "messages": [
                  {
                    "from_user_id": "US.13491208655302741918",
                    "id": "wamid.TEST",
                    "timestamp": "1700000000",
                    "type": "text",
                    "text": {
                      "body": "hello"
                    },
                    "from": "201234567899"
                  }
                ]
              }
            }
          ]
        }
      ]
    },
    "expected": {
      "kind": "message",
      "bsuid": "US.13491208655302741918",
      "messageType": "text",
      "messageBody": {
        "body": "hello"
      },
      "messageId": "wamid.TEST",
      "messageUnixTime": 1700000000,
      "senderPhone": null
    }
  },
  {
    "name": "sender phone read when replies by phone are on",
    "replyByPhone": true,
    "payload": {
      "object": "whatsapp_business_account",
      "entry": [
        {
          "changes": [
            {
              "value": {
                "metadata": {
                  "phone_number_id": "123456789",
                  "display_phone_number": "+1234567890"
                },
                "messages": [
                  {
                    "from_user_id": "US.13491208655302741918",
                    "id": "wamid.TEST",
                    "timestamp": "1700000000",
                    "type": "text",
                    "text": {
                      "body": "hello"
                    },
                    "from": "201234567899"
                  }
                ]
              }
            }
          ]
        }
      ]
    },
    "expected": {
      "kind": "message",
      "bsuid": "US.13491208655302741918",
      "messageType": "text",
      "messageBody": {
        "body": "hello"
      },
      "messageId": "wamid.TEST",
      "messageUnixTime": 1700000000,
      "senderPhone": "201234567899"
    }
  },
  {
    "name": "replies by phone on but no sender phone",
    "replyByPhone": true,
    "payload": {
      "object": "whatsapp_business_account",
      "entry": [
        {
          "changes": [
            {
              "value": {
                "metadata": {
                  "phone_number_id": "123456789",
                  "display_phone_number": "+1234567890"
                },
                "messages": [
                  {
                    "from_user_id": "US.13491208655302741918",
                    "id": "wamid.TEST",
                    "timestamp": "1700000000",
                    "type": "text",
                    "text": {
                      "body": "hello"
                    }
                  }
                ]
              }
            }
          ]
        }
      ]
    },
    "expected": {
      "kind": "message",
      "bsuid": "US.13491208655302741918",
      "messageType": "text",
      "messageBody": {
        "body": "hello"
      },
      "messageId": "wamid.TEST",
      "messageUnixTime": 1700000000,
      "senderPhone": null
    }
  },
  {
    "name": "status update",
    "replyByPhone": false,
    "payload": {
      "object": "whatsapp_business_account",
      "entry": [
        {
          "changes": [
            {
              "value": {
                "metadata": {
                  "phone_number_id": "123456789",
                  "display_phone_number": "+1234567890"
                },
                "statuses": [
                  {
                    "id": "wamid.S",
                    "status": "delivered"
                  }
                ]
              }
            }
          ]
        }
      ]
    },
    "expected": {
      "kind": "status"
    }
  },
  {
    "name": "another business number",
    "replyByPhone": false,
    "payload": {
      "object": "whatsapp_business_account",
      "entry": [
        {
          "changes": [
            {
              "value": {
                "metadata": {
                  "phone_number_id": "999",
                  "display_phone_number": "+1234567890"
                },
                "messages": [
                  {
                    "from_user_id": "US.13491208655302741918",
                    "id": "wamid.TEST",
                    "timestamp": "1700000000",
                    "type": "text",
                    "text": {
                      "body": "hello"
                    }
                  }
                ]
              }
            }
          ]
        }
      ]
    },
    "expected": {
      "kind": "other_number"
    }
  },
  {
    "name": "status for another business number",
    "replyByPhone": false,
    "payload": {
      "object": "whatsapp_business_account",
      "entry": [
        {
          "changes": [
            {
              "value": {
                "metadata": {
                  "phone_number_id": "999",
                  "display_phone_number": "+1234567890"
                },
                "statuses": [
                  {
                    "id": "x"
                  }
                ]
              }
            }
          ]
        }
      ]
    },
    "expected": {
      "kind": "other_number"
    }
  },
  {
    "name": "unsupported message type",
    "replyByPhone": false,
    "payload": {
      "object": "whatsapp_business_account",
      "entry": [
        {
          "changes": [
            {
              "value": {
                "metadata": {
                  "phone_number_id": "123456789",
                  "display_phone_number": "+1234567890"
                },
                "messages": [
                  {
                    "from_user_id": "US.13491208655302741918",
                    "id": "wamid.U",
                    "timestamp": "1700000000",
                    "type": "unsupported",
                    "errors": [
                      {
                        "code": 131051,
                        "title": "Message type is not supported"
                      }
                    ]
                  }
                ]
              }
            }
          ]
        }
      ]
    },
    "expected": {
      "kind": "message",
      "bsuid": "US.13491208655302741918",
      "messageType": "errors",
      "messageBody": [
        {
          "code": 131051,
          "title": "Message type is not supported"
        }
      ],
      "messageId": "wamid.U",
      "messageUnixTime": 1700000000,
      "senderPhone": null
    }
  },
  {
    "name": "image message",
    "replyByPhone": false,
    "payload": {
      "object": "whatsapp_business_account",
      "entry": [
        {
          "changes": [
            {
              "value": {
                "metadata": {
                  "phone_number_id": "123456789",
                  "display_phone_number": "+1234567890"
                },
                "messages": [
                  {
                    "from_user_id": "US.13491208655302741918",
                    "id": "wamid.I",
                    "timestamp": "1700000000",
                    "type": "image",
                    "image": {
                      "id": "1",
                      "mime_type": "image/jpeg"
                    }
                  }
                ]
              }
            }
          ]
        }
      ]
    },
    "expected": {
      "kind": "message",
      "bsuid": "US.13491208655302741918",
      "messageType": "image",
      "messageBody": {
        "id": "1",
        "mime_type": "image/jpeg"
      },
      "messageId": "wamid.I",
      "messageUnixTime": 1700000000,
      "senderPhone": null
    }
  },
  {
    "name": "no timestamp",
    "replyByPhone": false,
    "payload": {
      "object": "whatsapp_business_account",
      "entry": [
        {
          "changes": [
            {
              "value": {
                "metadata": {
                  "phone_number_id": "123456789",
                  "display_phone_number": "+1234567890"
                },
                "messages": [
                  {
                    "from_user_id": "US.13491208655302741918",
                    "id": "wamid.TEST",
                    "type": "text",
                    "text": {
                      "body": "hello"
                    }
                  }
                ]
              }
            }
          ]
        }
      ]
    },
    "expected": {
      "kind": "message",
      "bsuid": "US.13491208655302741918",
      "messageType": "text",
      "messageBody": {
        "body": "hello"
      },
      "messageId": "wamid.TEST",
      "messageUnixTime": null,
      "senderPhone": null
    }
  },
  {
    "name": "timestamp as a number",
    "replyByPhone": false,
    "payload": {
      "object": "whatsapp_business_account",
      "entry": [
        {
          "changes": [
            {
              "value": {
                "metadata": {
                  "phone_number_id": "123456789",
                  "display_phone_number": "+1234567890"
                },
                "messages": [
                  {
                    "from_user_id": "US.13491208655302741918",
                    "id": "wamid.TEST",
                    "timestamp": 1700000000,
                    "type": "text",
                    "text": {
                      "body": "hello"
                    }
                  }
                ]
              }
            }
          ]
        }
      ]
    },
    "expected": {
      "kind": "message",
      "bsuid": "US.13491208655302741918",
      "messageType": "text",
      "messageBody": {
        "body": "hello"
      },
      "messageId": "wamid.TEST",
      "messageUnixTime": 1700000000,
      "senderPhone": null
    }
  },
  {
    "name": "timestamp that is not a number",
    "replyByPhone": false,
    "payload": {
      "object": "whatsapp_business_account",
      "entry": [
        {
          "changes": [
            {
              "value": {
                "metadata": {
                  "phone_number_id": "123456789",
                  "display_phone_number": "+1234567890"
                },
                "messages": [
                  {
                    "from_user_id": "US.13491208655302741918",
                    "id": "wamid.TEST",
                    "timestamp": "abc",
                    "type": "text",
                    "text": {
                      "body": "hello"
                    }
                  }
                ]
              }
            }
          ]
        }
      ]
    },
    "expected": {
      "error": "invalid_payload",
      "pythonClass": "ValueError"
    }
  },
  {
    "name": "missing from_user_id, contact has user_id",
    "replyByPhone": false,
    "payload": {
      "object": "whatsapp_business_account",
      "entry": [
        {
          "changes": [
            {
              "value": {
                "metadata": {
                  "phone_number_id": "123456789",
                  "display_phone_number": "+1234567890"
                },
                "messages": [
                  {
                    "id": "wamid.TEST",
                    "timestamp": "1700000000",
                    "type": "text",
                    "text": {
                      "body": "hello"
                    }
                  }
                ],
                "contacts": [
                  {
                    "user_id": "US.999"
                  }
                ]
              }
            }
          ]
        }
      ]
    },
    "expected": {
      "error": "unexpected_payload",
      "pythonClass": "UnexpectedMetaPayloadError",
      "replyTo": "US.999",
      "message": "Missing key 'from_user_id' in messages[0]; keys present: ['id', 'text', 'timestamp', 'type']"
    }
  },
  {
    "name": "missing from_user_id, no contacts",
    "replyByPhone": false,
    "payload": {
      "object": "whatsapp_business_account",
      "entry": [
        {
          "changes": [
            {
              "value": {
                "metadata": {
                  "phone_number_id": "123456789",
                  "display_phone_number": "+1234567890"
                },
                "messages": [
                  {
                    "id": "wamid.TEST",
                    "timestamp": "1700000000",
                    "type": "text",
                    "text": {
                      "body": "hello"
                    }
                  }
                ]
              }
            }
          ]
        }
      ]
    },
    "expected": {
      "error": "unexpected_payload",
      "pythonClass": "UnexpectedMetaPayloadError",
      "replyTo": null,
      "message": "Missing key 'from_user_id' in messages[0]; keys present: ['id', 'text', 'timestamp', 'type']"
    }
  },
  {
    "name": "missing type",
    "replyByPhone": false,
    "payload": {
      "object": "whatsapp_business_account",
      "entry": [
        {
          "changes": [
            {
              "value": {
                "metadata": {
                  "phone_number_id": "123456789",
                  "display_phone_number": "+1234567890"
                },
                "messages": [
                  {
                    "from_user_id": "US.13491208655302741918",
                    "id": "wamid.TEST",
                    "timestamp": "1700000000",
                    "text": {
                      "body": "hello"
                    }
                  }
                ]
              }
            }
          ]
        }
      ]
    },
    "expected": {
      "error": "unexpected_payload",
      "pythonClass": "UnexpectedMetaPayloadError",
      "replyTo": "US.13491208655302741918",
      "message": "Missing key 'type' in messages[0]; keys present: ['from_user_id', 'id', 'text', 'timestamp']"
    }
  },
  {
    "name": "declared type has no matching key and no errors key",
    "replyByPhone": false,
    "payload": {
      "object": "whatsapp_business_account",
      "entry": [
        {
          "changes": [
            {
              "value": {
                "metadata": {
                  "phone_number_id": "123456789",
                  "display_phone_number": "+1234567890"
                },
                "messages": [
                  {
                    "from_user_id": "US.13491208655302741918",
                    "id": "wamid.TEST",
                    "timestamp": "1700000000",
                    "type": "text"
                  }
                ]
              }
            }
          ]
        }
      ]
    },
    "expected": {
      "error": "unexpected_payload",
      "pythonClass": "UnexpectedMetaPayloadError",
      "replyTo": "US.13491208655302741918",
      "message": "Missing key 'errors' in messages[0]; keys present: ['from_user_id', 'id', 'timestamp', 'type']"
    }
  },
  {
    "name": "declared type that is an object property name",
    "replyByPhone": false,
    "payload": {
      "object": "whatsapp_business_account",
      "entry": [
        {
          "changes": [
            {
              "value": {
                "metadata": {
                  "phone_number_id": "123456789",
                  "display_phone_number": "+1234567890"
                },
                "messages": [
                  {
                    "from_user_id": "US.13491208655302741918",
                    "id": "wamid.TEST",
                    "timestamp": "1700000000",
                    "type": "constructor",
                    "text": {
                      "body": "hello"
                    }
                  }
                ]
              }
            }
          ]
        }
      ]
    },
    "expected": {
      "error": "unexpected_payload",
      "pythonClass": "UnexpectedMetaPayloadError",
      "replyTo": "US.13491208655302741918",
      "message": "Missing key 'errors' in messages[0]; keys present: ['from_user_id', 'id', 'text', 'timestamp', 'type']"
    }
  },
  {
    "name": "empty body",
    "replyByPhone": false,
    "payload": {},
    "expected": {
      "error": "invalid_payload",
      "pythonClass": "Exception"
    }
  },
  {
    "name": "no object key",
    "replyByPhone": false,
    "payload": {
      "entry": [
        {
          "changes": [
            {
              "value": {
                "metadata": {
                  "phone_number_id": "123456789",
                  "display_phone_number": "+1234567890"
                },
                "messages": [
                  {
                    "from_user_id": "US.13491208655302741918",
                    "id": "wamid.TEST",
                    "timestamp": "1700000000",
                    "type": "text",
                    "text": {
                      "body": "hello"
                    }
                  }
                ]
              }
            }
          ]
        }
      ]
    },
    "expected": {
      "error": "invalid_payload",
      "pythonClass": "Exception"
    }
  },
  {
    "name": "empty entry list",
    "replyByPhone": false,
    "payload": {
      "object": "whatsapp_business_account",
      "entry": []
    },
    "expected": {
      "error": "invalid_payload",
      "pythonClass": "Exception"
    }
  },
  {
    "name": "empty changes list",
    "replyByPhone": false,
    "payload": {
      "object": "whatsapp_business_account",
      "entry": [
        {
          "changes": []
        }
      ]
    },
    "expected": {
      "error": "invalid_payload",
      "pythonClass": "Exception"
    }
  },
  {
    "name": "empty value",
    "replyByPhone": false,
    "payload": {
      "object": "whatsapp_business_account",
      "entry": [
        {
          "changes": [
            {
              "value": {}
            }
          ]
        }
      ]
    },
    "expected": {
      "error": "invalid_payload",
      "pythonClass": "Exception"
    }
  },
  {
    "name": "no metadata",
    "replyByPhone": false,
    "payload": {
      "object": "whatsapp_business_account",
      "entry": [
        {
          "changes": [
            {
              "value": {
                "messages": [
                  {
                    "from_user_id": "US.13491208655302741918",
                    "id": "wamid.TEST",
                    "timestamp": "1700000000",
                    "type": "text",
                    "text": {
                      "body": "hello"
                    }
                  }
                ]
              }
            }
          ]
        }
      ]
    },
    "expected": {
      "error": "invalid_payload",
      "pythonClass": "Exception"
    }
  },
  {
    "name": "no phone_number_id in metadata",
    "replyByPhone": false,
    "payload": {
      "object": "whatsapp_business_account",
      "entry": [
        {
          "changes": [
            {
              "value": {
                "metadata": {
                  "display_phone_number": "+1"
                },
                "messages": [
                  {
                    "from_user_id": "US.13491208655302741918",
                    "id": "wamid.TEST",
                    "timestamp": "1700000000",
                    "type": "text",
                    "text": {
                      "body": "hello"
                    }
                  }
                ]
              }
            }
          ]
        }
      ]
    },
    "expected": {
      "error": "invalid_payload",
      "pythonClass": "Exception"
    }
  },
  {
    "name": "neither messages nor statuses",
    "replyByPhone": false,
    "payload": {
      "object": "whatsapp_business_account",
      "entry": [
        {
          "changes": [
            {
              "value": {
                "metadata": {
                  "phone_number_id": "123456789",
                  "display_phone_number": "+1234567890"
                }
              }
            }
          ]
        }
      ]
    },
    "expected": {
      "error": "invalid_payload",
      "pythonClass": "Exception"
    }
  },
  {
    "name": "empty messages list",
    "replyByPhone": false,
    "payload": {
      "object": "whatsapp_business_account",
      "entry": [
        {
          "changes": [
            {
              "value": {
                "metadata": {
                  "phone_number_id": "123456789",
                  "display_phone_number": "+1234567890"
                },
                "messages": []
              }
            }
          ]
        }
      ]
    },
    "expected": {
      "error": "invalid_payload",
      "pythonClass": "IndexError"
    }
  },
  {
    "name": "only the first entry is read",
    "replyByPhone": false,
    "payload": {
      "object": "whatsapp_business_account",
      "entry": [
        {
          "changes": [
            {
              "value": {
                "metadata": {
                  "phone_number_id": "123456789",
                  "display_phone_number": "+1234567890"
                },
                "messages": [
                  {
                    "from_user_id": "US.13491208655302741918",
                    "id": "wamid.TEST",
                    "timestamp": "1700000000",
                    "type": "text",
                    "text": {
                      "body": "hello"
                    }
                  }
                ]
              }
            }
          ]
        },
        "garbage"
      ]
    },
    "expected": {
      "kind": "message",
      "bsuid": "US.13491208655302741918",
      "messageType": "text",
      "messageBody": {
        "body": "hello"
      },
      "messageId": "wamid.TEST",
      "messageUnixTime": 1700000000,
      "senderPhone": null
    }
  }
];

export const EMPTY_TEXT: { direction: string; format: string } = {
  "direction": "ZeroDivisionError",
  "format": "ZeroDivisionError"
};
