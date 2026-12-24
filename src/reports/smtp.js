'use strict';

/**
 * Send one email over SMTP with TLS from the first byte (port 465, e.g.
 * smtp.gmail.com). Small on purpose: one message, one or more recipients,
 * AUTH PLAIN, no attachments, so MIDAS needs no mail package.
 *
 * Never sends the password on an unencrypted connection, and never puts it in
 * an error message.
 */

const tls = require('tls');
const os = require('os');
const crypto = require('crypto');

const b64 = s => Buffer.from(s, 'utf8').toString('base64');
const wrap = s => s.replace(/(.{76})(?=.)/g, '$1\r\n');

function checkAddress(a) {
  if (!/^[^\s<>"(),:;@\\]+@[^\s<>"(),:;@\\]+$/.test(a)) throw new Error('Not an email address in the report settings');
  return a;
}

/** Build the message: multipart/alternative, base64, so lines stay short. */
function buildMessage({ from, to, subject, text, html, date = new Date() }) {
  const boundary = `midas-${crypto.randomBytes(12).toString('hex')}`;
  const part = (type, content) => [`--${boundary}`, `Content-Type: ${type}; charset=utf-8`, 'Content-Transfer-Encoding: base64', '', wrap(b64(content))];
  return [
    `From: MIDAS <${checkAddress(from)}>`,
    `To: ${to.map(checkAddress).join(', ')}`,
    `Subject: =?UTF-8?B?${b64(subject)}?=`,
    `Date: ${date.toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: <${crypto.randomUUID()}@midas.local>`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    '',
    ...part('text/plain', text),
    ...part('text/html', html),
    `--${boundary}--`,
    ''
  ].join('\r\n');
}

/**
 * @param {object} settings - { host, port, user, password, from, to: string[] }
 * @param {object} message - { subject, text, html }
 * @param {object} [options] - { connect (tests), timeoutMs }
 * @returns {Promise<string>} the server's last answer
 */
function send(settings, message, options = {}) {
  const { host, port = 465, user, password, from, to } = settings;
  const body = buildMessage({ from, to, ...message });
  const connect = options.connect || (() => tls.connect({ host, port, servername: host, minVersion: 'TLSv1.2' }));

  return new Promise((resolve, reject) => {
    const socket = connect();
    socket.setEncoding('utf8');
    let buffer = '';
    let step = 0;
    let finished = false;

    const finish = (err, value) => {
      if (finished) return;
      finished = true;
      socket.setTimeout(0);
      socket.end();
      if (err) { socket.destroy(); reject(err); } else resolve(value);
    };

    // [what this step is for, command to send after the previous answer, expected code]
    const steps = [
      ['connect', null, 220],
      ['greeting', `EHLO ${os.hostname().replace(/[^\w.-]/g, '') || 'midas'}`, 250],
      ['sign-in', `AUTH PLAIN ${b64(`\0${user}\0${password}`)}`, 235],
      ['sender', `MAIL FROM:<${checkAddress(from)}>`, 250],
      ...to.map(a => ['recipient', `RCPT TO:<${checkAddress(a)}>`, 250]),
      ['data', 'DATA', 354],
      // A line that starts with a dot would end the message early
      ['message', `${body.replace(/^\./gm, '..')}\r\n.`, 250],
      ['goodbye', 'QUIT', 221]
    ];

    const onReply = (code, text) => {
      const [name, , expected] = steps[step];
      if (code !== expected) {
        finish(new Error(`Mail server refused at ${name}: ${code} ${text.slice(0, 200)}`));
        return;
      }
      if (name === 'message') { // accepted; the goodbye does not matter
        socket.write('QUIT\r\n');
        finish(null, text);
        return;
      }
      step++;
      socket.write(`${steps[step][1]}\r\n`);
    };

    socket.setTimeout(options.timeoutMs || 30000, () => finish(new Error('Mail server did not answer in time')));
    socket.on('error', err => finish(new Error(`Mail connection failed: ${err.message}`)));
    socket.on('close', () => finish(new Error('Mail server closed the connection')));
    socket.on('data', (chunk) => {
      buffer += chunk;
      let end;
      while (!finished && (end = buffer.indexOf('\r\n')) !== -1) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const m = /^(\d{3})([ -])(.*)$/.exec(line);
        if (!m) { finish(new Error('Mail server sent an unexpected answer')); return; }
        if (m[2] === ' ') onReply(Number(m[1]), m[3]); // "250-" lines continue
      }
    });
  });
}

module.exports = { send, buildMessage };
