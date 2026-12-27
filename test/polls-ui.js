// Makes and answers polls in two real app windows against a private network.
// Screenshots go to the folder given as the first argument.
const { _electron } = require('playwright-core')
const assert = require('assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const createTestnet = require('hyperdht/testnet')

const shots = process.argv[2]
const root = path.join(__dirname, '..')
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aavant-polls-'))
const picture = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')

async function main() {
  const testnet = await createTestnet(4)
  const bootstrap = testnet.bootstrap.map((b) => `${b.host}:${b.port}`).join(',')
  const apps = []
  const problems = []

  async function launch(name, colorScheme) {
    const args = [root, '--storage', path.join(dir, name), '--bootstrap', bootstrap]
    if (process.getuid && process.getuid() === 0) args.push('--no-sandbox')
    const app = await _electron.launch({ executablePath: require('electron'), args, colorScheme })
    apps.push(app)
    const page = await app.firstWindow()
    page.setDefaultTimeout(12000)
    page.on('pageerror', (err) => problems.push(`${name}: ${err.message}`))
    page.on('console', (m) => ['error', 'warning'].includes(m.type()) && problems.push(`${name}: ${m.text()}`))
    return { app, page }
  }
  const shot = (page, name) => shots && page.screenshot({ path: path.join(shots, name + '.png') })
  const form = (page) => page.locator('dialog')
  const card = (page, question) => page.locator('.poll', { hasText: question })
  const setting = (page, label) => form(page).getByLabel(label, { exact: true })

  async function startPoll(page, question, ...options) {
    await page.getByRole('button', { name: 'New poll' }).click()
    await setting(page, 'Question').fill(question)
    for (const [i, option] of options.entries()) {
      if (i > 1) await form(page).getByRole('button', { name: 'Add an option' }).click()
      await form(page).getByLabel(`Option ${i + 1}`, { exact: true }).fill(option)
    }
  }
  const create = async (page) => {
    await form(page).getByRole('button', { name: 'Create poll' }).click()
    await form(page).waitFor({ state: 'detached' })
  }

  try {
    const { app: ownerApp, page: owner } = await launch('owner', 'light')
    await owner.locator('form').nth(1).getByLabel('Community name').fill('Aavant')
    await owner.locator('form').nth(1).getByLabel('Your name').fill('Owner')
    await owner.getByRole('button', { name: 'Create community' }).click()
    for (const [kind, name] of [['channel', 'News'], ['room', 'General']]) {
      await owner.getByRole('button', { name: `New ${kind}` }).click()
      await form(owner).getByLabel('Name', { exact: true }).fill(name)
      await form(owner).getByRole('button', { name: 'Create' }).click()
      await owner.locator('.room-title h1', { hasText: name }).waitFor()
    }
    await owner.getByRole('button', { name: /member/ }).click()
    await owner.getByRole('button', { name: 'Invite people' }).click()
    const invite = await form(owner).locator('textarea').inputValue()
    await owner.keyboard.press('Escape')

    const { page: ana } = await launch('ana', 'dark')
    await ana.getByLabel('Invite code').fill(invite)
    await ana.locator('form').first().getByLabel('Your name').fill('Ana Ruiz')
    await ana.getByRole('button', { name: 'Join' }).click()
    await ana.locator('.row', { hasText: 'General' }).click()

    // An ordinary member makes a visible poll with several answers, and others add an option.
    await startPoll(ana, 'Where should we meet?', 'Park', 'Library', 'Online')
    await setting(ana, 'Show who voted').check()
    await setting(ana, 'Let others add options (needs “Show who voted”)').check()
    await setting(ana, 'Allow multiple answers').check()
    await form(ana).locator('select').selectOption({ label: '1 day' })
    await shot(ana, '1-new-poll')
    await create(ana)
    const mine = card(ana, 'Where should we meet?')
    const theirs = card(owner, 'Where should we meet?')
    await theirs.getByLabel('Park').check()
    assert.equal(await theirs.locator('.poll-share').count(), 0, 'no results before voting')
    await theirs.getByRole('button', { name: 'Add an option' }).click()
    await form(owner).getByLabel('Option').fill('Rooftop')
    await form(owner).getByRole('button', { name: 'Add' }).click()
    await theirs.getByText('Added by Owner').waitFor()
    assert.ok(await theirs.getByLabel('Park').isChecked(), 'ticks survive a change to the poll')
    await theirs.getByRole('checkbox', { name: 'Rooftop' }).check()
    await theirs.getByRole('button', { name: 'Vote', exact: true }).click()
    await theirs.getByText('1 vote ').waitFor()
    await mine.getByLabel('Park').check()
    await mine.getByRole('button', { name: 'Vote', exact: true }).click()
    await mine.getByText('2 votes').waitFor()
    await shot(ana, '2-results')
    await mine.getByRole('button', { name: 'Show votes' }).click()
    await form(ana).locator('li', { hasText: 'Owner' }).first().waitFor()
    await shot(ana, '3-voters')
    await ana.keyboard.press('Escape')
    await theirs.getByRole('button', { name: 'Retract vote' }).click()
    await mine.getByText('1 vote ').waitFor()

    // Ending it, and the list of polls.
    await mine.hover()
    await ana.locator('.message', { has: mine }).getByRole('button', { name: 'More actions' }).click()
    assert.equal(await ana.getByRole('menuitem', { name: 'Edit' }).count(), 0)
    await ana.getByRole('menuitem', { name: 'End poll' }).click()
    await form(ana).getByRole('button', { name: 'End poll' }).click()
    await theirs.getByText('Final results').waitFor()
    await owner.getByRole('button', { name: 'Polls in General' }).click()
    await owner.locator('.side', { hasText: 'Ended' }).locator('.row', { hasText: 'Where should we meet?' }).click()
    await owner.locator('.message.flash').waitFor()

    // A quiz in a channel, with a picture, an explanation and a wrong answer.
    await owner.locator('.row', { hasText: 'News' }).first().click()
    const file = path.join(dir, 'dot.png')
    fs.writeFileSync(file, picture)
    await ownerApp.evaluate(({ dialog }, f) => {
      dialog.showOpenDialog = async () => ({ filePaths: [f] })
    }, file)
    await startPoll(owner, 'Which planet is largest?', 'Saturn', 'Jupiter')
    assert.equal(await setting(owner, 'Show who voted').count(), 0, 'channels are always anonymous')
    await setting(owner, 'Quiz: mark correct answers').check()
    await form(owner).getByRole('button', { name: 'Create poll' }).click()
    await form(owner).getByText('Mark the correct answer').waitFor()
    await form(owner).getByLabel('Correct answer').nth(0).check()
    await form(owner).getByLabel('Correct answer').nth(1).check()
    assert.equal(await form(owner).getByLabel('Correct answer').nth(0).isChecked(), false)
    await form(owner).getByLabel(/Explanation/).fill('It is more than twice as heavy as all the others together.')
    await form(owner).getByRole('button', { name: 'Picture' }).nth(1).click()
    await form(owner).getByRole('button', { name: 'Remove dot.png' }).waitFor()
    await shot(owner, '4-new-quiz')
    await create(owner)
    await ana.locator('.row', { hasText: 'News' }).first().click()
    const quiz = card(ana, 'Which planet is largest?')
    await quiz.locator('.poll-picture img').waitFor()
    assert.equal(await quiz.getByText('twice as heavy').count(), 0)
    assert.equal(await ana.getByRole('button', { name: 'New poll' }).count(), 0, 'members cannot post in channels')
    await shot(ana, '5-quiz')
    await quiz.getByRole('button', { name: 'Saturn' }).click()
    await quiz.getByText('twice as heavy').waitFor()
    await quiz.getByRole('img', { name: 'Wrong answer' }).waitFor()
    await quiz.getByRole('img', { name: 'Correct answer' }).waitFor()
    assert.equal(await quiz.getByRole('button', { name: 'Retract vote' }).count(), 0)
    await shot(ana, '6-quiz-answered')
    const own = card(owner, 'Which planet is largest?')
    await own.getByRole('button', { name: 'View results' }).click()
    await own.getByRole('button', { name: 'Back to voting' }).waitFor()
    await owner.locator('.row', { hasText: 'Poll: Which planet' }).waitFor()

    // A poll ends by itself, while nothing else happens.
    await owner.evaluate(() => window.aavant.call('state')).then(async ({ result }) => {
      const room = result.rooms.find((r) => r.name === 'News').id
      const { error } = await owner.evaluate(
        (args) => window.aavant.call('createPoll', args),
        { room, question: 'Quick one', options: [{ text: 'Yes' }], hide: true, closes: Date.now() + 7000 }
      )
      assert.equal(error, undefined)
    })
    await card(ana, 'Quick one').getByRole('button', { name: 'Yes' }).click()
    await card(ana, 'Quick one').getByText('Results are shown when it ends').waitFor()
    assert.equal(await card(ana, 'Quick one').getByText('100%').count(), 0)
    await card(ana, 'Quick one').getByText('Final results').waitFor()
    await card(ana, 'Quick one').getByText('100%').waitFor()

    assert.deepEqual(problems, [])
    console.log('ok: polls work between two app windows')
  } catch (err) {
    for (const [i, app] of apps.entries()) await shot(await app.firstWindow(), 'failure-' + i)?.catch?.(() => {})
    console.error(problems)
    throw err
  } finally {
    for (const app of apps) await app.close().catch(() => {})
    await testnet.destroy()
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
