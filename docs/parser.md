# Quick-add language

Type an expense like a message, in the app (**Add → Quick add**) or in the bot. It is rule-based: free, offline, no AI service. It always shows what it understood first. Nothing is saved until you tap **Save**.

Tests: `npm test` (`tests/hinglish.test.js`, `tests/quick.test.js`).

## Who, what, how much

| Type | Meaning |
|---|---|
| `Asha paid 1200 dinner` | Asha paid, split equally among everyone |
| `Ravi paid 600 cab for me and Meera` | only me and Meera share it |
| `800 petrol by Kabir except Ravi` / `excluding Ravi` / `Ravi bina` | everyone but Ravi |
| `Kabir paid 2.5k hotel` | `k` is thousand. Also `1 lakh`, `₹1,200`, `Rs 450`, `21rs` |
| `Meera gave Asha 500 cash` | a payment between two people |
| `refund 400 train for me, Asha` | a refund |
| `Asha paid 1000 and Ravi paid 500 petrol` | several payers: becomes one entry per payer |
| `dinner 1200, cab 600` or one entry per line | several entries (bot, up to 8) |

## Hinglish

`Asha ne 1200 ka dinner kiya` · `maine Ravi ko 300 diye` · `Ravi ne mujhe 700 diye cash` · `petrol 600 Asha ne, Kabir ko chhod ke` · `dedh hazaar hotel Meera ne diye`.
Number words: *dedh, dhai, saade teen sau, paanch hazaar, 1 lakh*. Words: *ne, ko, se, ke liye, ke bina, chhod ke, sab, wapas, udhaar, mujhe, meko*. Latin script only.

## Quantities, tips, dates, shares

| Type | Result |
|---|---|
| `4 chai at 30`, `4 x 30 chai`, `3 plates momo @ 80 each` | 4 × 30 = ₹120 |
| `dinner 1000 + 10% tip`, `bill 2000 + 5% gst` | amount plus the percentage |
| `on 12 dec`, `on the 12th`, `last night`, `kal raat`, `3 days ago` | sets the date |
| `dinner 1000 Ravi 70%` | Ravi pays 70%, the rest split equally |
| `dinner 1200 between Asha Ravi Meera 2:1:1` | shares in the order the names are typed |

## Names

- **Nicknames:** add them on **People → a person** (comma separated), or in the bot with `/nick asha paaji, sardarji`. `paaji paid 300 chai` then means Asha. `sardar ji` also matches `sardarji`.
- **Clear typos** (`satkr`, `Prateek` when only one person fits closely) are fixed silently.
- **Unclear names** (a word that could be a typo for someone, but not clearly) are **not guessed**: the app and the bot ask "Who is “prateek”?" with buttons.
- Ordinary words (`dinner`, `hotel`, `taxi`) are never mistaken for names.

## Learning

The bot remembers categories: a title you used before keeps its category.
