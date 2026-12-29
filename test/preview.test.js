const test = require('brittle')
const https = require('https')
const path = require('path')
const { execFileSync } = require('child_process')
const fs = require('fs')
const os = require('os')
const { fetchPreview, checkPreview, readPreview, isPublic, targetOf, aboutPage, measure } = require('../lib/preview')
const { setup, until } = require('./helpers')

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
const JPEG_START = Buffer.from('ffd8ffe000104a46494600010100000100010000ffc0001108019002580301', 'hex') // 600 by 400

test('only addresses on the internet count as public', (t) => {
  for (const ok of ['140.82.121.4', '8.8.8.8', '172.32.0.1', '192.0.66.2', '2606:4700::6810:84e5', '64:ff9b::8c52:7904', '64:ff9b::140.82.121.4']) t.ok(isPublic(ok), ok)
  for (const no of [
    '0.0.0.0', '10.1.2.3', '100.64.0.1', '127.0.0.1', '169.254.169.254', '172.16.0.1', '172.31.255.255', '192.168.1.1', '198.18.0.1', '224.0.0.1', '255.255.255.255',
    '::', '::1', '::ffff:127.0.0.1', '::ffff:7f00:1', 'fe80::1', 'fc00::1', 'fd12:3456::1', 'ff02::1', '2002:7f00:1::', '2001:db8::1', '2001::1', '64:ff9b::7f00:1', '64:ff9b::192.168.1.1', 'fe80::1%en0', 'localhost', ''
  ]) t.absent(isPublic(no), no)
})

test('only plain web links on the usual port can have a preview', (t) => {
  t.is(targetOf('http://example.com/a?b=c').href, 'https://example.com/a?b=c', 'over HTTPS')
  t.is(targetOf('/x', 'https://example.com/a').href, 'https://example.com/x')
  for (const no of [
    'https://example.com:8443/', 'http://example.com:8080/', 'https://user:pass@example.com/', 'ftp://example.com/', 'file:///etc/passwd', 'javascript:alert(1)',
    'https://127.0.0.1/', 'https://2130706433/', 'https://0x7f.1/', 'https://[::1]/', 'https://[::ffff:10.0.0.1]/', 'nonsense'
  ]) t.is(targetOf(no), null, no)
})

test('a page says what it is about', (t) => {
  t.alike(aboutPage('<html><HEAD><title>Plain &amp; simple</title><meta name=description content="Some words"></head><meta property="og:title" content="Too late">'), {
    title: 'Plain & simple', about: 'Some words', image: ''
  })
  const page = `<!-- <meta property="og:title" content="no"> --><script>"<meta property='og:title' content='no'>"</script>
    <meta content='It&#39;s > "this"' property='og:title' /><meta property="og:title" content="second">
    <meta property="og:description" content="One&#x2019;s"><meta name="twitter:image" content="/a.png?x=1&amp;y=2">`
  t.alike(aboutPage(page), { title: 'It\'s > "this"', about: 'One’s', image: '/a.png?x=1&y=2' })
})

test('no page keeps the app busy', (t) => {
  const size = 1024 * 1024
  for (const part of ['<', '<meta ', '<meta a="', "<meta a='b\" ", '<title>', '<script>', '<!--', '&#', '<meta a =', ' ', '<meta' + ' '.repeat(1000)]) {
    const start = Date.now()
    aboutPage(part.repeat(size / part.length))
    aboutPage('<meta ' + part.repeat(size / part.length))
    t.ok(Date.now() - start < 1500, JSON.stringify(part.slice(0, 12)))
  }
})

test('the size of a picture comes from its content', (t) => {
  t.alike(measure(PNG), { type: 'image/png', width: 1, height: 1 })
  t.alike(measure(JPEG_START), { type: 'image/jpeg', width: 600, height: 400 })
  t.is(measure(JPEG_START.subarray(0, 24)), null)
  t.is(measure(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')), null)
  t.is(measure(Buffer.alloc(0)), null)
})

test('what another app says about a page is checked', (t) => {
  const url = 'https://example.com/a'
  const image = { type: 'image/jpeg', size: 100, width: 60, height: 40 }
  const text = `see ${url}.`
  t.alike(readPreview({ url, title: 'A\n\u202eB ', about: 5, image, more: 1 }, text), { url, title: 'A B', about: '', image })
  t.is(readPreview({ url, title: 'A' }, 'no link'), null, 'the link is not in the message')
  t.is(readPreview({ url: 'javascript:alert(1)', title: 'A' }, 'javascript:alert(1)'), null)
  t.is(readPreview({ url, title: '' }, text), null)
  t.is(readPreview({ url, title: 'A', image: { ...image, type: 'image/svg+xml' } }, text).image, null)
  t.is(readPreview({ url, title: 'A', image: { ...image, size: 1e6 } }, text).image, null)
  for (const bad of [null, 'x', [], {}, { url: 5 }]) t.is(readPreview(bad, text), null)
  t.is(checkPreview({ url, title: 'A', image: { type: 'image/png', data: PNG.toString('base64'), width: 1, height: 1 } }, text).image.size, PNG.length)
})

// A website on this computer. The real checks would refuse it, so `site` stands in for them.
async function website(t, pages) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-site-'))
  const [key, cert] = ['key.pem', 'cert.pem'].map((name) => path.join(dir, name))
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '2', '-subj', '/CN=site.test', '-addext', 'subjectAltName=DNS:site.test'], { stdio: 'ignore' })
  const asked = []
  const server = https.createServer({ key: fs.readFileSync(key), cert: fs.readFileSync(cert) }, (req, res) => {
    asked.push(req)
    pages[req.url](res)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.teardown(() => {
    server.closeAllConnections()
    server.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  const { port } = server.address()
  const options = {
    port,
    ca: fs.readFileSync(cert),
    lookup: (host, opts, cb) => (opts.all ? cb(null, [{ address: '127.0.0.1', family: 4 }]) : cb(null, '127.0.0.1', 4))
  }
  return { asked, options, get: (at, more) => fetchPreview('https://site.test' + at, { ...options, ...more }) }
}

const html = (body, type = 'text/html; charset=utf-8') => (res) => {
  res.setHeader('content-type', type)
  res.end(body)
}
const go = (to) => (res) => {
  res.writeHead(302, { location: to })
  res.end()
}

test('a preview is made from the page behind a link', async (t) => {
  const { asked, options, get } = await website(t, {
    '/a': html('<title>Garden day</title><meta property="og:description" content="Bring gloves"><meta property="og:image" content="/p.png"></head>'),
    '/p.png': html(PNG, 'image/png'),
    '/moved': go('/a'),
    '/loop': go('/loop'),
    '/inside': go('https://192.168.1.1/'),
    '/steal': html('<title>Router</title><meta property="og:image" content="https://10.0.0.1/p.png"></head>'),
    '/old': html(Buffer.from('<title>Caf\xe9</title>', 'latin1'), 'text/html; charset=ISO-8859-1'),
    '/none': html('<p>nothing'),
    '/text': html('<title>no</title>', 'text/plain'),
    '/fake.png': html('<svg/>', 'image/png'),
    '/broken': (res) => ((res.statusCode = 500), html('<title>Error</title>')(res)),
    '/endless': (res) => {
      res.setHeader('content-type', 'text/html')
      res.write('<title>Long</title>')
      const more = () => {
        while (!res.destroyed && res.write('x'.repeat(65536)));
        if (!res.destroyed) res.once('drain', more)
      }
      more()
    },
    '/slow': (res) => {
      res.setHeader('content-type', 'text/html')
      res.write('<title>Slow</title>')
    }
  })
  const url = 'https://site.test/a'
  t.alike(await get('/a'), { url, title: 'Garden day', about: 'Bring gloves', image: { type: 'image/png', data: PNG.toString('base64') } })
  for (const { headers } of asked) {
    t.absent(/dawley|p2p/i.test(JSON.stringify(headers)), 'does not say which app asks')
    t.absent(headers.cookie || headers.referer)
  }
  t.is((await get('/moved')).title, 'Garden day')
  t.is((await get('/moved')).url, 'https://site.test/moved', 'the link stays what was written')
  t.is(await get('/loop'), null)
  t.is(await get('/inside'), null, 'cannot lead into the local network')
  t.alike(await get('/steal'), { url: 'https://site.test/steal', title: 'Router', about: '', image: null })
  t.is((await get('/old')).title, 'Café')
  for (const none of ['/none', '/text', '/fake.png', '/broken']) t.is(await get(none), null, none)
  t.is((await get('/p.png')).image.type, 'image/png', 'a link to a picture')
  t.is((await get('/endless')).title, 'Long', 'reads only the start')
  t.is(await get('/slow', { limits: { time: 300 } }), null, 'gives up')
  t.is(await get('/a', { ca: undefined }), null, 'needs a valid certificate')
  t.is(await fetchPreview('https://localhost/', { port: options.port, ca: options.ca }), null, 'finds nothing on this computer')
})

const LINK = 'https://example.com/garden'
const preview = () => ({ url: LINK, title: 'Garden day', about: 'Bring gloves', image: { type: 'image/png', data: PNG.toString('base64'), width: 600, height: 315 } })
const SHOWN = { url: LINK, title: 'Garden day', about: 'Bring gloves', image: { type: 'image/png', size: PNG.length, width: 600, height: 315 } }

test('a preview goes to a community with its message, and is erased with it', async (t) => {
  const { community } = await setup(t)
  const [owner, ana] = await community('Ana')
  const room = await owner.createRoom({ kind: 'room', name: 'General' })
  const file = path.join(os.tmpdir(), 'preview-note-' + process.pid + '.txt')
  fs.writeFileSync(file, 'hello')
  t.teardown(() => fs.rmSync(file, { force: true }))
  const id = await owner.send({ room, text: 'Come to ' + LINK, files: [{ path: file, name: 'note.txt', type: 'text/plain' }], preview: preview() })
  const find = async () => (await ana.messages({ room })).messages.find((m) => m.id === id)
  await until(find, 'the message arrives')
  const m = await find()
  t.alike(m.preview, SHOWN)
  t.is(m.files.length, 1, 'its picture does not show as a file')
  t.alike(await ana.readPreview({ id }), { type: 'image/png', data: PNG.toString('base64') })
  t.is((await ana.shared({ room, kind: 'pictures' })).length, 0)
  const [stored] = await ana._allFiles()
  t.is(stored.ranges.length, 1)
  t.is(stored.stills.length, 1)

  await owner.edit({ id, text: 'Never mind' })
  await until(async () => (await find()).text === 'Never mind', 'the edit arrives')
  t.is((await find()).preview, null, 'goes with the link')
  await t.exception(ana.readPreview({ id }), /no longer there/)

  await owner.remove({ id })
  const [{ start }] = stored.stills
  await until(async () => !(await owner.files.has(start)) && !(await stored.core.has(start)), 'the picture is erased')

  const plain = await owner.send({ room, text: 'no link', preview: preview() })
  t.is((await owner.message(plain)).preview, null, 'only for a link in the text')
  const full = await owner.send({ room, text: LINK, files: new Array(10).fill({ path: file, name: 'n', type: 'text/plain' }), preview: preview() })
  t.alike((await owner.message(full)).preview, { ...SHOWN, image: null }, 'ten files leave no room for its picture')
})

test('a preview goes with a private message once the other person accepted', async (t) => {
  const { client } = await setup(t)
  const opts = { postTimes: { deposit: 300, retry: [200, 400, 800], refused: 1000 } }
  const a = await client('a', opts)
  const b = await client('b', opts)
  const home = await a.create({ community: 'Home', name: 'Ann' })
  await until(async () => (await a.state()).communities[0].status === 'ready', 'is made')
  await b.join({ invite: await a.get(home).createInvite({ label: 'Test' }), name: 'Bob' })
  for (const p of [a, b]) await until(() => p.chats.world.communities.some((c) => c.members.size === 2), 'sees everyone')
  const [ann, bob] = [a.account.member, b.account.member]

  await a.chatSend({ key: bob, text: 'first ' + LINK, preview: preview() })
  t.is(a.chat({ key: bob }).messages[0].preview, null, 'not with a request')
  await until(async () => (await b.state()).chats[0]?.status === 'request', 'the request arrives')
  await b.chatAccept({ key: ann })
  await until(async () => (await a.state()).chats[0].status === 'open', 'the answer arrives')

  const id = await a.chatSend({ key: bob, text: LINK, preview: preview() })
  const find = () => b.chat({ key: ann }).messages.find((m) => m.id === id)
  await until(() => find()?.preview, 'the preview arrives')
  t.alike(find().preview, SHOWN)
  t.alike(b.chatReadPreview({ key: ann, id }), { type: 'image/png', data: PNG.toString('base64') })
  t.is((await b.state()).chats[0].unread, 2, 'does not count as a message')
  await a.chatRemove({ key: bob, id })
  await until(() => !find(), 'the message goes')
  t.absent([...b.chats.chats.get(ann).events.values()].some((e) => e.t === 'preview'), 'with its preview')
})

test('previews can be turned off', async (t) => {
  const { client } = await setup(t)
  const p = await client('a')
  t.is((await p.state()).previews, true)
  await p.setPreviews({ on: false })
  t.is(await p.linkPreview({ url: LINK }), null)
  await p.create({ community: 'Home', name: 'Ann' })
  t.is((await p.state()).previews, false, 'also for whoever uses this device next')
})
