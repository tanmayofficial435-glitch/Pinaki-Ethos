# Pinaki Ethos

**An AI-powered creative design platform under Pinaki & Co.**

Website: https://pinaki-ethos.vercel.app

## Founding Team

- **Founder:** Tanmay Satpute
- **Co-founder:** Prajwal Ghosh

Pinaki Ethos is an independently developed project built by its founding team. This repository documents the project's source code, development activity, and publicly stated founding roles.

## About

Pinaki Ethos aims to make creative design more accessible through AI-powered tools and an approachable design experience.

## Project Information

- **Project:** Pinaki Ethos
- **Parent initiative:** Pinaki & Co.
- **Website:** https://pinaki-ethos.vercel.app
- **Repository:** https://github.com/tanmayofficial435-glitch/Pinaki-Ethos

## Ownership and Attribution Notice

This README identifies the project's founding team and provides a public record of the roles claimed by the project. It is not a company registration certificate, trademark registration, copyright registration, or independent legal determination of ownership. Any formal intellectual-property rights and agreements remain subject to applicable law and the actual contributions and arrangements of the people involved.

---

**A Pinaki & Co. initiative.**


## Token database (Cloudflare D1)

The token ledger uses the existing Cloudflare D1 database named \`pinaki_tokens\`.

Before enabling the token API in Vercel:

1. Apply \`cloudflare/migrations/0001_token_ledger.sql\` to \`pinaki_tokens\` using the Cloudflare D1 console or D1 execute API.
2. Configure these Vercel Production environment variables:
   - \`CF_ACCOUNT_ID\`: Cloudflare account ID
   - \`CF_D1_DATABASE_ID\`: UUID of the \`pinaki_tokens\` D1 database
   - \`CF_API_TOKEN\`: a server-side Cloudflare API token with D1 read and write permissions
3. Redeploy the Vercel project after the migration and variables are confirmed.

Never expose \`CF_API_TOKEN\` in browser code or commit it to this repository. The token API accesses D1 only from server-side API routes.
