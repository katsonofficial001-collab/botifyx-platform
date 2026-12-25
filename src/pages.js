'use strict';

const SUPPORT = process.env.SUPPORT_EMAIL ? `<a href="mailto:${process.env.SUPPORT_EMAIL}">${process.env.SUPPORT_EMAIL}</a>` : 'the support address that will be listed on this site before launch';
const UPDATED = 'December 17, 2026';

const MARK = '<svg class="mark" viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="9" fill="currentColor"/><path d="M9 10.5l7 5.5-7 5.5" fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/><path d="M18 22h6" stroke="#8ef0d4" stroke-width="3" stroke-linecap="round"/></svg>';

const head = (title, desc) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><script>try{document.documentElement.dataset.theme=localStorage.getItem("bx.theme")||"light"}catch(e){}</script><title>${title}</title><meta name="description" content="${desc}"><link rel="icon" href="/favicon.svg" type="image/svg+xml"><link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:opsz,wght@12..96,500;12..96,700;12..96,800&family=DM+Sans:wght@400;500;700&family=JetBrains+Mono:wght@400;600&display=swap"><link rel="stylesheet" href="/site.css"></head>`;

const header = () => `<header class="top"><div class="wrap bar"><a class="brand" href="/?landing">${MARK}<span>Botifyx</span></a><nav aria-label="Main"><a href="/#agent">Meet Agent 1</a><a href="/docs">Docs</a><a href="/login">Log in</a><a class="btn primary" href="/signup">Start building</a></nav></div></header>`;

const footer = () => `<footer class="foot"><div class="wrap foot-grid"><div><a class="brand" href="/?landing">${MARK}<span>Botifyx</span></a><p class="muted small">Describe what you want built. Agent 1 does the work and shows you every step.</p></div><div><h3>Product</h3><a href="/#agent">Meet Agent 1</a><a href="/#can-do">What it can do</a><a href="/docs">Docs</a><a href="/signup">Create an account</a></div><div><h3>Legal</h3><a href="/terms">Terms of Service</a><a href="/privacy">Privacy Policy</a><a href="/refunds">Refund Policy</a><a href="/billing">Billing</a></div></div><div class="wrap foot-base"><span>&copy; 2026 Botifyx. All rights reserved.</span><span>Gemini and Groq are trademarks of their respective owners.</span></div></footer>`;

const shell = (title, desc, body, cls) => head(title, desc) + `<body class="${cls || ''}">${header()}${body}${footer()}</body></html>`;
const prose = (title, body) => shell(title + ' | Botifyx', title, `<main class="wrap prose"><h1>${title}</h1><p class="muted">Last updated ${UPDATED}</p>${body}</main>`);

function landing() {
  const cap = [
    ['Runs real commands', 'Installs packages, runs tests, uses git and builds your project on a real Linux machine. Every command shows up in the chat as it runs.'],
    ['Writes and organizes files', 'Creates and edits files in your private workspace. Browse, download or delete them any time from the Files panel.'],
    ['Checks its own work', 'A second agent verifies finished work before you see it, so you hear about problems from Agent 1 first.'],
    ['Works on two things at once', 'Side jobs run in parallel while the main task keeps moving, which saves you real waiting time.'],
    ['Sends things back', 'Ask for a download and Agent 1 zips the files and hands you a card to tap. Upload files and photos the same way with the + button.'],
    ['You stay in control', 'Let it run freely, or switch off auto-run and approve every command yourself. One toggle, changeable mid-conversation.']
  ].map(([t, d]) => `<article class="cap"><h3>${t}</h3><p>${d}</p></article>`).join('');
  return shell('Botifyx | Describe it. Agent 1 builds it.', 'Botifyx is a coding platform where an AI agent runs real commands, writes real files and checks its own work.', `
<main>
<section class="hero wrap">
  <div class="hero-copy">
    <h1>Describe it.<br>Agent 1 builds it.</h1>
    <p class="lead">Botifyx is a coding platform powered by Google Antigravity. The agent runs real commands and writes real files inside a secure Google-hosted sandbox.</p>
    <div class="cta"><a class="btn primary big" href="/signup">Start building</a><a class="btn big" href="/login">Log in</a></div>
    <p class="muted small">Free while we test. No card needed.</p>
  </div>
  <div class="mock" aria-hidden="true">
    <div class="mock-user">Build a snake game in Python and zip it up for me.</div>
    <p class="mock-text">On it. I'll write the game, make sure it compiles, then package it.</p>
    <div class="mock-cmd"><span class="dot"></span><span>Ran</span><code>python3 -m py_compile snake.py</code></div>
    <div class="mock-cmd"><span class="dot"></span><span>Ran</span><code>python3 test_snake.py</code></div>
    <p class="mock-text">All 4 tests pass and the sub-agent confirmed the game loop runs.</p>
    <div class="mock-file"><b>snake-game.zip</b><span>6.2 KB</span><i>Download</i></div>
  </div>
</section>

<section class="agent wrap" id="agent">
  <div class="agent-card">
    <div class="avatar" aria-hidden="true">1</div>
    <div>
      <h2>Meet Agent 1</h2>
      <p class="lead">Our first agent, and the one you talk to. Give it a goal in plain language and it plans the steps, does the work and reports back with results instead of promises.</p>
      <ul class="ticks">
        <li>Writes, runs and debugs code in your own workspace</li>
        <li>Calls on a fast sub-agent to verify work or take on side tasks</li>
        <li>Reads the files and photos you upload</li>
        <li>Streams every command so you always know what it is doing</li>
      </ul>
      <p class="muted small">Agent 2 is on the way. Agent 1 keeps improving first.</p>
    </div>
  </div>
</section>

<section class="wrap block" id="can-do"><h2>What Botifyx can do</h2><div class="caps">${cap}</div></section>

<section class="wrap block"><h2>How it works</h2>
  <ol class="steps">
    <li><b>Describe what you need.</b><span>Type it out, or attach files and photos with the + button.</span></li>
    <li><b>Agent 1 gets to work.</b><span>Watch commands run live. Stop it with one tap if it heads the wrong way.</span></li>
    <li><b>Take the result.</b><span>Review the answer, open your files, or download everything as a zip.</span></li>
  </ol>
</section>

<section class="wrap block partners"><h2>Built with</h2>
  <div class="logos">
    <div class="logo"><img src="/partners/gemini.svg" alt="Gemini" height="34"><p>Gemini powers Agent 1's reasoning and tool use.</p></div>
    <div class="logo"><img src="/partners/groq.svg" alt="Groq" height="34"><p>Groq runs the fast sub-agent that checks work.</p></div>
  </div>
</section>

<section class="wrap block final"><h2>Ready when you are.</h2><a class="btn primary big" href="/signup">Start building</a></section>
</main>`);
}

const authPage = (mode) => {
  const login = mode === 'login';
  return head((login ? 'Log in' : 'Create your account') + ' | Botifyx', 'Botifyx account') + `<body class="authbody">
<main class="auth"><a class="brand" href="/?landing">${MARK}<span>Botifyx</span></a>
<form id="f" class="card" novalidate>
<h1>${login ? 'Welcome back' : 'Create your account'}</h1>
<label>Email<input name="email" type="email" autocomplete="email" required></label>
<label>Password<input name="password" type="password" autocomplete="${login ? 'current-password' : 'new-password'}" minlength="8" required></label>
<p class="err" id="err" role="alert"></p>
<button class="btn primary big" type="submit">${login ? 'Log in' : 'Sign up'}</button>
<p class="muted small">${login ? 'New here? <a href="/signup">Create an account</a>' : 'By signing up you agree to the <a href="/terms">Terms</a> and <a href="/privacy">Privacy Policy</a>.<br>Already have an account? <a href="/login">Log in</a>'}</p>
</form></main>
<script>
document.getElementById('f').addEventListener('submit',async function(e){e.preventDefault();var err=document.getElementById('err');err.textContent='';var b=this.querySelector('button');b.disabled=true;
try{var r=await fetch('/api/${login ? 'login' : 'signup'}',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:this.email.value,password:this.password.value})});var j=await r.json().catch(function(){return{}});
if(r.ok){location.href='/app';return}err.textContent=j.error||'Something went wrong.'}catch(x){err.textContent='Network error. Try again.'}b.disabled=false});
</script></body></html>`;
};

const docs = () => shell('Docs | Botifyx', 'How to use Botifyx and Agent 1', `<main class="wrap prose"><h1>Docs</h1><p class="muted">Everything you need to get productive with Agent 1.</p>
<h2>Getting started</h2><p>Create an account, open the chat and describe what you want built. Agent 1 plans the work, runs commands in your private workspace and replies with what it did. Each conversation keeps its own history.</p>
<h2>Uploading files and photos</h2><p>Tap the <b>+</b> button next to the message box and choose Files, Photos or Camera. Uploads are saved to the <code>uploads</code> folder in your workspace (25 MB per file) and attached to your message. Agent 1 can read text files and see photos.</p>
<h2>Your files</h2><p>Open <b>Files</b> in the sidebar to browse your workspace, download a file, download a whole folder as a zip, or delete things. When Agent 1 sends you something it appears in the chat as a download card and is also saved in the <code>outputs</code> folder.</p>
<h2>Auto-run and approvals</h2><p>In Settings, <b>Auto-run commands</b> is on by default: Agent 1 runs commands without asking. Turn it off and every command waits for your Allow or Deny. You can flip it any time, even mid-task.</p>
<h2>Stopping a request</h2><p>While Agent 1 is working, the send button becomes a stop button. Tapping it cancels the request and any command that is running.</p>
<h2>The terminal</h2><p>Open <b>Terminal</b> in the sidebar for your own shell in the same workspace. Use <code>pkg install &lt;name&gt;</code> to add software, just like Termux. To give git or Agent 1 a token, put a line such as <code>GITHUB_TOKEN=your-token</code> in <code>~/.agent_env</code>. Without a token, git works on public repositories.</p>
<h2>Tips</h2><p>Be specific about the result you want. Ask Agent 1 to test what it builds. For big jobs, tell it to work in a new folder so your files stay tidy. If a request stops at its step limit, say "continue".</p>
<h2>Limits</h2><p>Commands time out after a few minutes, file uploads are limited to 25 MB, and one request runs at a time per account.</p>
<h2>Support</h2><p>Contact ${SUPPORT}.</p></main>`);

const terms = () => prose('Terms of Service', `<p>These terms are a draft and should be reviewed by a qualified lawyer before Botifyx opens to the public.</p>
<h2>1. Using Botifyx</h2><p>Botifyx lets you chat with AI agents that can run commands and manage files in a private workspace. You must provide accurate account details, keep your password safe, and be responsible for activity on your account.</p>
<h2>2. Acceptable use</h2><p>Do not use Botifyx to break the law, attack or probe other systems, send spam, mine cryptocurrency, distribute malware, infringe others' rights, or try to break out of your workspace or reach other users' data. We may suspend accounts that do.</p>
<h2>3. Your content</h2><p>You own the files and messages you put into Botifyx. You give us permission to store and process them to run the service, including sending your messages to our AI providers.</p>
<h2>4. AI output</h2><p>Agents can make mistakes. Review everything before relying on it, especially code that touches money, security or other people's data. Commands run in your workspace and can change or delete your files.</p>
<h2>5. Availability</h2><p>Botifyx is provided as is, while in testing. We may change, pause or remove features and may delete data during testing.</p>
<h2>6. Termination</h2><p>You can stop using Botifyx at any time. We may suspend or end access for breaking these terms.</p>
<h2>7. Liability</h2><p>To the extent the law allows, Botifyx is not liable for indirect or consequential losses, or for loss of data or profits arising from your use of the service.</p>
<h2>8. Changes and contact</h2><p>We may update these terms and will post the new date here. Questions: ${SUPPORT}.</p>`);

const privacy = () => prose('Privacy Policy', `<p>This policy is a draft and should be reviewed by a qualified lawyer before Botifyx opens to the public.</p>
<h2>What we collect</h2><p>Your email address, a hashed version of your password, your conversations, the files you upload or that agents create, and a log of what agents did in your workspace. We use a session cookie to keep you logged in.</p>
<h2>How we use it</h2><p>To run the service, keep your account secure, fix problems and prevent abuse. We do not sell your data.</p>
<h2>Service providers</h2><p>Your messages, and the file contents and command output that the agent reads, are sent to Google (Gemini / Antigravity) to generate responses. Their own terms and privacy policies apply to that processing.</p>
<h2>Retention and deletion</h2><p>We keep your data while your account is active. You can delete conversations and files yourself in the app, and you can ask us to delete your account and data.</p>
<h2>Security</h2><p>Passwords are hashed and provider API keys are encrypted at rest. No system is perfectly secure, so do not put secrets you cannot afford to lose into your workspace.</p>
<h2>Contact</h2><p>Privacy questions or deletion requests: ${SUPPORT}.</p>`);

const billing = () => prose('Billing', `<h2>Free while we test</h2><p>Botifyx is free during testing. We do not collect payment details and you will not be charged.</p>
<h2>When paid plans arrive</h2><p>Plans, usage, invoices and your payment method will be managed on this page. We will announce pricing before anything is charged, and nothing will be billed without your agreement.</p>`);

const refunds = () => prose('Refund Policy', `<h2>Today</h2><p>Botifyx is free, so there is nothing to refund.</p>
<h2>When paid plans launch</h2><p>This page will explain how refunds work for each plan, including how to request one. We will publish the final policy before any payment is taken.</p>
<h2>Questions</h2><p>Contact ${SUPPORT}.</p>`);

const notFound = () => shell('Not found | Botifyx', 'Page not found', '<main class="wrap prose"><h1>That page does not exist</h1><p><a href="/?landing">Back to the home page</a></p></main>');

module.exports = { landing, login: () => authPage('login'), signup: () => authPage('signup'), docs, terms, privacy, billing, refunds, notFound };
