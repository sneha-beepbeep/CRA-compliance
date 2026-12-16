// Synthetic sample data for the CRA tracker demo. The vendor, product, people
// and dates are invented. Requirement citations are real references; their
// short titles in the product are still pending legal review, so the demo
// shows the citation only, plus a neutral description written for this demo.
// AI Act content removed from the demo on 2026-12-15; the product still covers it.
window.DEMO_DATA = {
  // The four CRA rows in the set-up form (Part B), in form order.
  requirements: [
    { id: 'defaults', field: 'ev-defaults', citation: 'CRA Annex I, Part I(2)(b)', note: 'Secure-by-default configuration',
      labelNote: 'secure-by-default configuration',
      linkHelp: 'For example, your hardening guide or a document describing default settings. Paste a web address only. We don’t open or check it.',
      example: 'https://docs.example.com/scorekit/secure-defaults' },
    { id: 'updates', field: 'ev-updates', citation: 'CRA Annex I, Part I(2)(c)', note: 'Security updates',
      labelNote: 'security updates',
      linkHelp: 'For example, your security-update policy or release notes that list security fixes.',
      example: 'https://example.com/scorekit/security-updates' },
    { id: 'access', field: 'ev-access', citation: 'CRA Annex I, Part I(2)(d)', note: 'Protection from unauthorised access',
      labelNote: 'protection from unauthorised access',
      linkHelp: 'For example, your authentication and access-control documentation.',
      example: 'https://docs.example.com/scorekit/access-control' },
    { id: 'sbom', field: 'ev-sbom', citation: 'CRA Annex I, Part II(1)', note: 'Components and SBOM',
      labelNote: 'components and SBOM',
      linkHelp: 'For example, your software bill of materials (SBOM) in CycloneDX or SPDX format, or the page where you publish it.',
      example: 'https://example.com/scorekit-3.2-sbom.json' },
  ],
  // Used by "Fill in sample values". Links use the reserved example.com domain.
  // Three of four links, so step 3 shows both statuses.
  sample: {
    company: 'Northwind Scoring (fictional)',
    product: 'ScoreKit',
    version: '3.2',
    responder: 'Security lead',
    links: {
      defaults: 'https://docs.example.com/scorekit/secure-defaults',
      updates: 'https://example.com/scorekit/security-updates',
      access: 'https://docs.example.com/scorekit/access-control',
      sbom: '',
    },
    awareHoursAgo: 3,
    etype: 'vuln',
  },
};
