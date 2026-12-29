'use strict';

/**
 * Send one email over SMTP. Port 465 uses TLS from the first byte; any other
 * port (587) must switch to TLS with STARTTLS before the sign-in. Hetzner
 * blocks 465 for new servers and leaves 587 open. Small on purpose: one
 * message, one or more recipients, AUTH PLAIN, so MIDAS needs no mail package.
 *
 * Never sends the password on an unencrypted connection, and never puts it in
 * an error message.
 */

const net = require('net');
const tls = require('tls');
const os = require('os');
const crypto = require('crypto');

const b64 = s => Buffer.from(s, 'utf8').toString('base64');
const wrap = s => s.replace(/(.{76})(?=.)/g, '$1\r\n');

function checkAddress(a) {
  if (!/^[^\s<>"(),:;@\\]+@[^\s<>"(),:;@\\]+$/.test(a)) throw new Error('Not an email address in the report settings');
  return a;
}

/**
 * Build the message, base64 so lines stay short: text and HTML as
 * multipart/alternative, inside multipart/mixed when there are attachments
 * ([{ filename, type, content: Buffer }]).
 */
function buildMessage({ from, to, subject, text, html, attachments = [], date = new Date() }) {
  const newBoundary = () => `midas-${crypto.randomBytes(12).toString('hex')}`;
  const inner = newBoundary();
  const outer = newBoundary();
  const part = (type, content) => [`--${inner}`, `Content-Type: ${type}; charset=utf-8`, 'Content-Transfer-Encoding: base64', '', wrap(b64(content))];
  const file = (a) => {
    if (!/^[\w.-]+$/.test(a.filename)) throw new Error('Bad attachment name');
    return [`--${outer}`, `Content-Type: ${a.type}`, 'Content-Transfer-Encoding: base64',
      `Content-Disposition: attachment; filename="${a.filename}"`, '', wrap(a.content.toString('base64'))];
  };
  const alternative = [
    `Content-Type: multipart/alternative; boundary="${inner}"`,
    '',
    ...part('text/plain', text),
    ...part('text/html', html),
    `--${inner}--`
  ];
  return [
    `From: MIDAS <${checkAddress(from)}>`,
    `To: ${to.map(checkAddress).join(', ')}`,
    `Subject: =?UTF-8?B?${b64(subject)}?=`,
    `Date: ${date.toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: <${crypto.randomUUID()}@midas.local>`,
    'MIME-Version: 1.0',
    ...(attachments.length
      ? [`Content-Type: multipart/mixed; boundary="${outer}"`, '', `--${outer}`, ...alternative, ...attachments.flatMap(file), `--${outer}--`]
      : alternative),
    ''
  ].join('\r\n');
}

/**
 * @param {object} settings - { host, port, user, password, from, to: string[] }
 * @param {object} message - { subject, text, html, attachments? }
 * @param {object} [options] - { connect, tlsOptions (tests), startTls, timeoutMs }
 * @returns {Promise<string>} the server's last answer
 */
function send(settings, message, options = {}) {
  const { host, port = 465, user, password, from, to } = settings;
  const body = buildMessage({ from, to, ...message });
  const tlsOptions = { servername: host, minVersion: 'TLSv1.2', ...options.tlsOptions };
  const implicitTls = port === 465;
  const connect = options.connect || (() => (implicitTls ? tls.connect({ host, port, ...tlsOptions }) : net.connect({ host, port })));
  // A caller that brings its own connection says itself whether to upgrade it
  const startTls = options.startTls ?? (!options.connect && !implicitTls);
  const hello = `EHLO ${os.hostname().replace(/[^\w.-]/g, '') || 'midas'}`;

  return new Promise((resolve, reject) => {
    let socket = null;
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
      ['greeting', hello, 250],
      ...(startTls ? [['encryption', 'STARTTLS', 220], ['encrypted greeting', hello, 250]] : []),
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
      if (name === 'encryption') {
        // Anything already received came unencrypted and must not be trusted
        if (buffer) { finish(new Error('Mail server sent data before encryption started')); return; }
        const plain = socket;
        plain.removeAllListeners('data');
        plain.setTimeout(0);
        use(tls.connect({ socket: plain, ...tlsOptions }));
        socket.once('secureConnect', () => socket.write(`${steps[step][1]}\r\n`));
        return;
      }
      socket.write(`${steps[step][1]}\r\n`);
    };

    const onData = (chunk) => {
      buffer += chunk.toString('utf8');
      let end;
      while (!finished && (end = buffer.indexOf('\r\n')) !== -1) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const m = /^(\d{3})([ -])(.*)$/.exec(line);
        if (!m) { finish(new Error('Mail server sent an unexpected answer')); return; }
        if (m[2] === ' ') onReply(Number(m[1]), m[3]); // "250-" lines continue
      }
    };

    const use = (s) => {
      socket = s;
      s.setTimeout(options.timeoutMs || 30000, () => finish(new Error('Mail server did not answer in time')));
      s.on('error', err => finish(new Error(`Mail connection failed: ${err.message}`)));
      s.on('close', () => finish(new Error('Mail server closed the connection')));
      s.on('data', onData);
    };
    use(connect());
  });
}

module.exports = { send, buildMessage };
