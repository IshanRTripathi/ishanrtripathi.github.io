import * as THREE from 'three'
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js'
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js'
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js'
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js'
import { R, dirToMap } from './core/geo.js'
import { smoothstep } from './core/noise.js'
import { Input } from './core/input.js'
import { Quality } from './core/quality.js'
import { Ambience } from './core/audio.js'
import { ArcadeHall } from './ui/arcade.js'
import { FullMap } from './ui/fullmap.js'
import { layout, coastRadius } from './world/layout.js'
import { ISLANDS, islandSigned, structureSpots, signSpots } from './world/islands.js'
import { coastDistance } from './world/terrain.js'
import { createLights } from './world/lights.js'
import { UI } from './ui/ui.js'
import { projects, career, contact, arcade } from './content.js'
import { Interior } from './interior/interior.js'
import { Errands, landmarksOf, boardsOf, lighthousesOf, progressText } from './errands.js'
import { GAMES } from './arcade/games.js'
import { Missions } from './missions/missions.js'
import { createMissionView } from './missions/missionView.js'

const params = new URLSearchParams(location.search)
const isTouch = window.matchMedia('(pointer: coarse)').matches || params.has('touch')

// the jobs from the phone's Missions app; their events reach the app once it exists
const missions = new Missions((e) => app.missionEvent(e))

const ui = new UI({
    isTouch,
    onExplore: () => app.explore(),
    onClose: () => app.canvas.focus({ preventScroll: true }),
    onSound: (on) => app.ambience.setEnabled(on),
    onPrompt: () => app.promptAction(),
    missions: { list: () => missions.list(), start: (id) => app.startMission(id), cancel: () => app.cancelMission() }
})

function webglAvailable()
{
    try
    {
        const c = document.createElement('canvas')
        return !!(window.WebGL2RenderingContext && c.getContext('webgl2'))
    }
    catch
    {
        return false
    }
}

const FOG = new THREE.Color('#F5AE93')

// the planet's surface, for the landing screen's hover: a ray from the camera meets it at the sea's level
const PLANET = new THREE.Sphere(new THREE.Vector3(), R)
const _planetHit = new THREE.Vector3()
// what a building's door leads into, for the prompt
const PLACE = { cinema: 'the movie hall', hospital: 'the hospital', cafe: 'the chai shack', arcade: 'the Game Arcade', studio: 'the studio', club: 'the Gilded Lily' }
const MAIN_ISLAND = { name: 'The city', blurb: 'My projects, the trophies and the chai shack on the beach' }

// the island at a point on the map (x, z), if it is on land: the main island, or one of the others
function islandUnder(m)
{
    let best = { s: coastRadius(Math.atan2(m.z, m.x)) - Math.hypot(m.x, m.z), island: MAIN_ISLAND }
    for(const island of ISLANDS)
    {
        const s = islandSigned(island, m.x, m.z)
        if(s > best.s) best = { s, island }
    }
    return best.s > 0.6 ? best.island : null
}

class App
{
    constructor()
    {
        this.canvas = document.querySelector('canvas.world')
        this.canvas.tabIndex = -1
        this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: true, powerPreference: 'high-performance' })
        this.renderer.setSize(window.innerWidth, window.innerHeight, false)
        this.renderer.toneMapping = THREE.NeutralToneMapping
        this.renderer.toneMappingExposure = 1.04
        this.renderer.shadowMap.enabled = true
        this.renderer.shadowMap.type = THREE.PCFShadowMap
        this.scene = new THREE.Scene()
        this.camera = new THREE.PerspectiveCamera(45, window.innerWidth / window.innerHeight, 0.1, 1400)
        this.fog = new THREE.Fog(FOG.clone(), 60, 210)
        this.scene.fog = this.fog
        // phones get a smaller shadow map and resolution cap
        this.lights = createLights(this.scene, { shadowSize: isTouch ? 1024 : 2048 })

        // neon glow
        this.composer = new EffectComposer(this.renderer)
        // the pass draws whichever scene is on show: the city, or the room you are in
        this.renderPass = new RenderPass(this.scene, this.camera)
        this.composer.addPass(this.renderPass)
        this.bloom = new UnrealBloomPass(new THREE.Vector2(window.innerWidth, window.innerHeight), 0.7, 0.4, 0.95)
        this.composer.addPass(this.bloom)
        this.composer.addPass(new OutputPass())
        this.bloomOn = !params.has('nobloom')
        this.quality = new Quality(this.renderer, {
            maxRatio: isTouch ? 1.5 : 2,
            onRatio: (ratio) => { this.composer.setPixelRatio(ratio); this.composer.setSize(window.innerWidth, window.innerHeight) },
            onLowest: () => this.setBloom(false)
        })


        this.input = new Input(this.canvas)
        ui.bindStick(this.input)
        ui.bindFullscreen()
        ui.bindRotateHint()
        this.ambience = new Ambience()
        // every button clicks; closing a card and starting a game have their own sounds
        document.addEventListener('click', (e) =>
        {
            const button = e.target.closest?.('button')
            if(!button) return
            const kind = button.matches('[data-action*="close"], [data-fullmap="close"]') ? 'close'
                : button.matches('[data-action="play"]') ? 'confirm'
                : button.matches('[data-action="phone"]') ? 'switch'
                : 'click'
            this.ambience.ui(kind)
        })
        // the errands: side missions, kept in this browser. The arcade reports each game it starts and ends.
        // the goals that follow the world's size come from its island and game counts
        this.errands = new Errands({ islands: ISLANDS.length, games: GAMES.length })
        this.errandTimer = 0
        this.wasInside = false
        window.addEventListener('pagehide', () => this.errands.save())
        // the Game Arcade hall, opened from its door
        this.arcade = new ArcadeHall({
            onClose: () => this.canvas.focus({ preventScroll: true }),
            onPlay: (game) => { this.errands.playedGame(game.id); this.pushErrands() },
            onOver: (game) => { this.errands.gameOver(game.id, game.score); this.pushErrands() }
        })
        ui.bindThrottle(this.input)
        // the city map, opened with M or the Map button; the city pauses behind it
        this.fullMap = new FullMap({
            canOpen: () => this.state === 'play' && !this.arcade.isOpen && !ui.modalOpen,
            onJump: (dest) => this.jump(dest)
        })
        ui.onMap = () => this.fullMap.toggle()
        ui.onMinimapZoom = (f) => this.minimap?.zoomBy(f)
        ui.onRadio = () => this.nextStation()
        ui.onJump = () => this.input.pressed.add('Space')
        ui.externalModal = () => this.arcade.isOpen || this.fullMap.isOpen
        this.wasFlying = false
        this.missions = missions
        this.warned = new Set() // the time warnings already sounded for the mission on hand
        this.timer = new THREE.Timer()
        this.timer.connect(document)
        this.time = 0
        this.state = 'title' // title | intro | play
        this.raycaster = new THREE.Raycaster()
        this.visited = new Set()
        this.inMarker = null

        window.addEventListener('resize', () => this.resize())
        // mobile browsers resize the visible area when their toolbars slide away
        window.visualViewport?.addEventListener('resize', () => this.resize())
        window.addEventListener('orientationchange', () => setTimeout(() => this.resize(), 250))
        window.addEventListener('keydown', (e) =>
        {
            if(this.state === 'play' && e.code === 'KeyP' && !(e.target instanceof HTMLInputElement)) ui.togglePhone()
        })
        this.resize()
    }

    setBloom(on)
    {
        this.bloomOn = on
    }

    async build()
    {
        // signs are painted on canvases, so wait for the fonts first
        await Promise.race([
            Promise.all([
                document.fonts.load('80px "Anton"'),
                document.fonts.load('80px "Yellowtail"'),
                document.fonts.load('500 34px "Barlow Semi Condensed"'),
                document.fonts.load('600 34px "Barlow Semi Condensed"')
            ]),
            new Promise((resolve) => setTimeout(resolve, 3000))
        ]).catch(() => {})

        const [ { World }, { Player }, { CameraRig }, { occlusion }, { Minimap }, { Environment } ] = await Promise.all([
            import('./world/world.js'),
            import('./player/player.js'),
            import('./player/cameraRig.js'),
            import('./world/forest.js'),
            import('./ui/minimap.js'),
            import('./world/environment.js')
        ])
        this.occlusion = occlusion
        this.world = new World(this.scene)
        this.world.renderer = this.renderer
        // the places the map can fly you to: the city's airstrip, and each island's
        this.destinations = this.world.airstrips.map((strip) => this.destinationFor(strip))
        this.fullMap.setDestinations(this.destinations)
        setTimeout(() => this.fullMap.prepare(), 5000) // the map terrain, sampled in the background
        // time of day, seasons and weather
        this.environment = new Environment({
            scene: this.scene, renderer: this.renderer, lights: this.lights, sky: this.world.sky, fog: this.fog,
            bloom: this.bloom, ambience: this.ambience, details: this.world.details, params
        })
        ui.bindSky({
            state: () => this.environment.state,
            set: (kind, value) =>
            {
                if(kind === 'time') this.environment.setTime(value)
                if(kind === 'season') this.environment.setSeason(value)
                if(kind === 'weather') this.environment.setWeather(value)
            }
        })
        this.player = new Player(this.world, this.input)
        // what the errands measure each frame: the player, the vehicles and the airstrips, plus the places to
        // find. Those places never move, so their lists are made once here and not every frame.
        this.landmarks = landmarksOf(ISLANDS, structureSpots)
        this.errandWorld = {
            player: this.player, vehicles: this.world.vehicles, airstrips: this.world.airstrips,
            landmarks: this.landmarks, boards: boardsOf(ISLANDS, signSpots), lighthouses: lighthousesOf(layout.sites, ISLANDS, structureSpots)
        }
        this.pushErrands()
        this.rig = new CameraRig(this.camera, this.input)
        this.missionView = createMissionView(this.scene)
        // the buildings you can walk into, and the rooms inside them
        this.doors = layout.sites.filter((site) => site.entrance)
        this.interior = new Interior({
            input: this.input, ui, player: this.player, camera: this.camera, rig: this.rig, renderer: this.renderer, world: this.world,
            figures: () => this.world.figures,
            ambience: this.ambience,
            openContent: (id) => this.openStop({ career, contact, arcade }[id])
        })
        this.rig.titleShift = this.titleShift()
        this.rig.viewShift = { ...this.rig.titleShift }
        this.rig.colliders = this.world.colliders
        this.minimap = new Minimap(ui.minimapCanvas)
        this.loadCharacter()

        // stops in the order the road passes them
        const order = [ 'achievements', ...projects.map((p) => p.id), 'career', 'contact' ]
        this.stops = order.map((id) => this.world.interactables.find((i) => i.content.id === id)).filter(Boolean)
        // every stop on the city map: where it is, what it's called and how to colour it
        this.mapStops = this.world.interactables.map((i) =>
        {
            const at = i.marker || i
            const arcade = i.content.kind === 'arcade'
            const color = arcade || i.content.id === 'contact' ? '#2DE2E6' : i.content.id === 'career' || i.content.id === 'achievements' ? '#FFE45E' : '#FF3EA5'
            return { id: i.content.id, x: at.x, z: at.z, label: arcade ? 'Game Arcade' : i.content.place, color, size: 8 }
        })

        // hide the character inside the house until the intro
        const door = this.doorPoints()
        this.player.x = door.inside.x
        this.player.z = door.inside.z
        this.player.yaw = door.yaw
        this.player.sync()

        this.bindPlayerEvents()
        this.canvas.addEventListener('pointerup', (e) => this.click(e))
        // the landing screen: the island under the pointer is named in a tooltip
        this.canvas.addEventListener('pointermove', (e) => { if(e.pointerType !== 'touch') this.hoverIsland(e) })
        this.canvas.addEventListener('pointerdown', (e) => { if(e.pointerType === 'touch') this.hoverIsland(e) })
        this.canvas.addEventListener('pointerleave', () => ui.hideIslandTip())

        // compile shaders before the first frame anyone sees
        this.rig.update(0, 0, this.player)
        this.environment.prepareCompile(true)
        this.renderer.compile(this.scene, this.camera)
        this.environment.prepareCompile(false)
        this.renderer.setAnimationLoop(() => this.tick())

        if(params.has('debug')) window.app = this
        ui.ready()
        window.__ready = true
        if(params.has('play')) this.explore(true)
    }

    async loadCharacter()
    {
        const { registry } = await import('./models/registry.js')
        const model = await registry.character()
        if(!model) return
        const { TripoCharacter } = await import('./player/tripoCharacter.js')
        const replacement = new TripoCharacter(model)
        const old = this.player.character
        this.scene.remove(old.root)
        this.scene.add(replacement.root)
        this.player.character = replacement
        this.player.sync()
    }

    titleShift()
    {
        const w = window.innerWidth
        const h = window.innerHeight
        // phones sideways: planet on the right half, beside the text
        if(w > h && h < 540) return { x: w * 0.24, y: h * 0.06 }
        // a bigger planet sits a little further right, so it clears the name
        if(w > 900) return { x: w * 0.26, y: 0 }
        // portrait: the planet rises from the bottom, under the text
        if(h > w) return { x: 0, y: h * 0.3 }
        return { x: w * 0.12, y: h * 0.12 }
    }

    doorPoints()
    {
        const main = layout.main
        const start = main.at(0)
        const out = main.at(6 / main.length)
        return {
            inside: layout.studioInside,
            door: layout.studioDoor,
            out,
            yaw: Math.atan2(start.tx, start.tz),
            outYaw: Math.atan2(out.tx, out.tz)
        }
    }

    // a place to fly to: beside the plane at the near end of an airstrip, facing down it
    destinationFor(strip)
    {
        const { runway } = strip
        const start = runway.start
        // a few metres to the side of the plane, so you stand beside it, not in it
        const side = { x: -runway.t.z, z: runway.t.x }
        return {
            id: strip.id,
            label: strip.name,
            x: runway.mid.x,
            z: runway.mid.z,
            spot: { x: start.x + side.x * 4.5, z: start.z + side.z * 4.5, yaw: start.yaw }
        }
    }

    // on foot: footsteps by stride, the stamina bar, the jump button, and the camera widening in a sprint
    updateOnFoot(dt)
    {
        const p = this.player
        const walking = p.mode === 'walk'
        if(walking && !p.swimming && p.jumpH === 0 && p.speed > 0.8)
        {
            this.stride = (this.stride || 0) + p.speed * dt
            const length = p.sprinting ? 2.7 : 1.6
            if(this.stride > length)
            {
                this.stride -= length
                this.ambience.sfx('step', { level: Math.min(1, p.speed / 10.5) })
            }
        }
        // the bar is the stamina on foot and the boost in a boat
        const boating = p.mode === 'ride' && p.vehicle && p.vehicle.kind === 'boat'
        ui.setStamina(walking ? p.stamina : boating ? p.boost : 1, walking && p.winded)
        ui.setJump(walking && !p.swimming)
        const kick = p.sprinting ? 6 : 0
        this.fovKick = (this.fovKick || 0) + (kick - (this.fovKick || 0)) * Math.min(1, dt * 5)
        const fov = (window.innerWidth < window.innerHeight ? 58 : 45) + this.fovKick
        if(Math.abs(this.camera.fov - fov) > 0.01)
        {
            this.camera.fov = fov
            this.camera.updateProjectionMatrix()
        }
    }

    // the next radio station (then off); the radio needs the sound on
    nextStation()
    {
        if(!this.ambience.enabled)
        {
            ui.showArea('Radio', 'Turn the sound on first, with the Sound button')
            return
        }
        const station = this.ambience.radioNext()
        this.ambience.ui('switch')
        ui.showArea(station ? `${station.name} ${station.freq}` : 'Radio off', station ? station.tag : 'Press T to tune in again')
    }

    // the dial's text: the station, or how to turn the radio on
    radioLabel()
    {
        if(!this.ambience.enabled) return 'Radio · turn the sound on'
        const station = this.ambience.radio?.current
        return station ? `${station.name} ${station.freq} · T` : 'Radio off · T'
    }

    // a mission from the phone: it sets the target and shows the brief
    startMission(id)
    {
        if(this.state !== 'play' || this.interior.active) return false
        return missions.start(id)
    }

    cancelMission()
    {
        missions.cancel()
    }

    // what a mission tells the game as it goes: the banners, the sounds and the rewards
    missionEvent(e)
    {
        if(!this.canvas) return
        const m = e.mission
        if(e.type === 'start')
        {
            this.ambience.sfx('missionStart')
            this.warned = new Set()
            ui.showArea(m.title, m.brief)
        }
        else if(e.type === 'progress')
        {
            this.ambience.sfx('checkpoint')
            ui.showArea(`${e.label} ${e.count} of ${e.total}`, e.count < e.total ? 'Keep going' : 'All done')
        }
        else if(e.type === 'step')
        {
            this.ambience.sfx('checkpoint')
            ui.showArea('Done', `Next: ${missions.target ? missions.target.label : ''}`)
        }
        else if(e.type === 'complete')
        {
            this.ambience.sfx('missionPass')
            setTimeout(() => this.ambience.sfx('cash'), 900)
            ui.showArea('Mission complete', `${m.title}: +$${e.pay.toLocaleString('en-US')}`)
        }
        else if(e.type === 'fail')
        {
            this.ambience.sfx('missionFail')
            ui.showArea('Mission failed', `${m.title}: ${e.reason}. Try again from the phone`)
        }
        else if(e.type === 'cancel')
        {
            ui.showArea('Mission dropped', m.title)
        }
        // the markers and the HUD card follow the mission, including the moment it ends
        this.missionView.update(missions.active ? missions.marks : null)
        if(!missions.active) this.player.ramps = []
        ui.setMission(missions.active ? missions : null)
    }

    // the map's fast travel: close the map and stand beside the plane at that airstrip
    jump(dest)
    {
        if(this.state !== 'play' || this.arcade.isOpen) return false
        if(!this.player.jumpTo(dest.spot.x, dest.spot.z, dest.spot.yaw))
        {
            ui.showArea('Not yet', 'Land the plane and stop before you jump')
            return false
        }
        // the camera turns to face the way you now face, down the strip, and goes straight there
        this.rig.yaw = dest.spot.yaw
        this.rig.snap()
        this.fullMap.close()
        this.ambience.ui('confirm')
        ui.showArea(dest.label, 'Your plane is parked at the near end of the strip')
        return true
    }

    explore(skip = false)
    {
        if(this.state !== 'title') return
        this.state = 'intro'
        // on phones: go fullscreen and sideways where the browser allows it (needs this tap)
        if(isTouch && !skip) ui.enterFullscreen()
        ui.enterWorld()
        ui.setPlaying(true)
        this.canvas.focus({ preventScroll: true })
        const door = this.doorPoints()
        // the camera ends up in front of Ishan, looking back at his place with
        // the name sign over the door in shot (a little to one side, so the
        // parked car doesn't pull the camera in)
        this.rig.yaw = door.outYaw + Math.PI + 0.42
        this.rig.distance = 7.2
        this.rig.pitch = 0.15
        this.rig.startFly(skip ? 0.01 : 3.8)

        this.player.runScript([
            { wait: skip ? 0 : 1.7 },
            { to: { x: door.door.x, z: door.door.z }, speed: 2.0 },
            { to: { x: door.out.x, z: door.out.z }, speed: 2.4 },
            { face: door.outYaw },
            { wave: skip ? 0.2 : 2.2 },
            { call: () => { this.settleTarget = door.outYaw; this.settleStart = this.time } }
        ], () =>
        {
            this.state = 'play'
            this.input.enabled = true
            ui.showHud()
            this.helpTimer = this.time
        })
    }

    bindPlayerEvents()
    {
        const events = this.player.events
        events.addEventListener('read', (e) =>
        {
            this.ambience.ui('open')
            this.openStop(e.detail)
        })
        events.addEventListener('nearby', (e) =>
        {
            const item = e.detail
            if(item && item.content.place !== this.lastPlace)
            {
                this.lastPlace = item.content.place
                ui.showArea(item.content.place, item.content.title !== item.content.place ? item.content.title : '')
            }
        })
        events.addEventListener('eject', () =>
        {
            this.ambience.whoosh()
            ui.showArea('Bailed out', 'Steer with A and D, W slows the fall')
        })
        events.addEventListener('landed', () =>
        {
            this.ambience.ui('drop')
            ui.showArea('Back on the ground', 'Your parachute got you down safely')
        })
        events.addEventListener('notice', (e) => ui.showArea('Not here', e.detail))
        events.addEventListener('jump', () => this.ambience.sfx('jump'))
        events.addEventListener('land', (e) => { if(e.detail > 2.5) this.ambience.sfx('land', { level: Math.min(1, e.detail / 9) }) })
        events.addEventListener('boatjump', () => this.ambience.sfx('jump'))
        events.addEventListener('boatland', (e) =>
        {
            this.ambience.splash()
            this.ambience.sfx('land', { level: Math.min(1, e.detail / 8) })
        })
        events.addEventListener('winded', () =>
        {
            this.ambience.sfx('puff')
            ui.showArea('Out of breath', 'Catch your breath to sprint again')
        })
        events.addEventListener('splash', () =>
        {
            this.ambience.splash()
            ui.showArea('Splash!', 'The sea brought you back to the nearest shore')
        })
        events.addEventListener('waved', () =>
        {
            if(!this.sawContact)
            {
                this.sawContact = true
                const contact = this.world.interactables.find((i) => i.id === 'contact')
                if(contact) setTimeout(() => { if(this.player.mode === 'sit') this.openStop(contact.content) }, 400)
            }
        })
    }

    openStop(content)
    {
        // the arcade is a place to play, not a project to read
        if(content.kind === 'arcade')
        {
            this.input.keys.clear()
            this.arcade.open()
            return
        }
        const index = projects.findIndex((p) => p.id === content.id)
        ui.openCard(content, index >= 0 ? { index, total: projects.length } : {})
        this.input.keys.clear()
        const before = this.visited.size
        this.visited.add(content.id)
        if(this.visited.size === this.stops.length && before < this.stops.length)
            setTimeout(() => ui.showArea('All caught up', 'Thanks for looking around'), 600)
    }

    nextStop()
    {
        return this.stops.find((s) => !this.visited.has(s.content.id)) || null
    }

    promptAction()
    {
        const p = this.player
        if(this.interior.active) return this.interior.act()
        // standing at a front door comes first: a stop that is only near by does not take it
        if(p.mode === 'ride') p.dismount()
        else if(p.nearVehicle) p.mount(p.nearVehicle)
        else if(p.mode === 'walk' && this.doorNear()) this.interior.enter(this.doorNear())
        else if(p.nearby) this.openStop(p.nearby.content)
        else if(p.mode === 'sit') p.standUp()
    }

    // the building whose front door you are standing at, if any
    doorNear()
    {
        const p = this.player
        return this.doors.find((site) => Math.hypot(site.entrance.x - p.x, site.entrance.z - p.z) < 2.4) || null
    }

    updatePrompt()
    {
        const p = this.player
        if(this.state !== 'play') return ui.setPrompt(null)
        if(this.interior.active)
        {
            const prompt = this.interior.prompt()
            return prompt ? ui.setPrompt(prompt.key, prompt.label) : ui.setPrompt(null)
        }
        if(p.mode === 'ride') return ui.setPrompt('E', p.vehicle.kind === 'car' ? 'Get out of the car' : p.vehicle.kind === 'plane' || p.vehicle.kind === 'heli' ? (p.vehicle.flight.onGround ? `Get out of the ${p.vehicle.kind === 'heli' ? 'helicopter' : 'plane'}` : 'Bail out with the parachute') : p.vehicle.kind === 'boat' ? 'Get off the boat' : 'Get off the scooter')
        if(p.mode === 'sit') return ui.setPrompt('W', 'Stand up')
        if(p.nearVehicle) return ui.setPrompt('E', p.nearVehicle.label)
        const door = p.mode === 'walk' ? this.doorNear() : null
        if(door) return ui.setPrompt('E', `Go inside ${PLACE[door.interior] || 'the building'}`)
        if(p.nearby) return ui.setPrompt('Enter', `See ${p.nearby.content.title}`)
        ui.setPrompt(null)
    }

    // walking (or driving slowly) into a marker opens that stop
    checkMarkers()
    {
        const p = this.player
        if(p.mode !== 'walk' && !(p.mode === 'ride' && Math.abs(p.speed) < 3)) return
        // at a front door the marker stays quiet: you are going in, not reading the stop
        if(this.doorNear()) { this.inMarker = null; return }
        let inside = null
        for(const item of this.world.interactables)
        {
            const m = item.marker
            if(m && Math.hypot(m.x - p.x, m.z - p.z) < 1.25) inside = item
        }
        if(inside && inside !== this.inMarker && !ui.modalOpen) this.openStop(inside.content)
        this.inMarker = inside
    }

    // the island under a pointer on the landing screen, if it is over land
    hoverIsland(e)
    {
        // a drag turns the planet and hides the name until it stops
        if(this.state !== 'title' || ui.modalOpen || this.input.drag.moved > 6) { ui.hideIslandTip(); return }
        const rect = this.canvas.getBoundingClientRect()
        const pointer = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1)
        this.raycaster.setFromCamera(pointer, this.camera)
        const hit = this.raycaster.ray.intersectSphere(PLANET, _planetHit)
        const island = hit ? islandUnder(dirToMap(hit.normalize())) : null
        if(!island) { ui.hideIslandTip(); return }
        ui.showIslandTip(island.name, island.blurb, e.clientX, e.clientY, e.pointerType === 'touch')
    }

    click(e)
    {
        if(this.state === 'title' || ui.modalOpen) return
        if(this.input.drag.moved > 6) return
        const rect = this.canvas.getBoundingClientRect()
        const pointer = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1)
        this.raycaster.setFromCamera(pointer, this.camera)
        const targets = []
        for(const item of this.world.interactables)
        {
            if(item.face) targets.push(item.face)
            if(item.siteObject) targets.push(item.siteObject)
        }
        const hit = this.raycaster.intersectObjects(targets, true)[0]
        if(!hit || hit.distance > 70) return
        const item = this.world.interactables.find((i) =>
        {
            let o = hit.object
            while(o)
            {
                if(o === i.face || o === i.siteObject) return true
                o = o.parent
            }
            return false
        })
        if(item) this.openStop(item.content)
    }

    resize()
    {
        const w = window.innerWidth
        const h = window.innerHeight
        this.camera.aspect = w / h
        this.camera.fov = w < h ? 58 : 45
        this.camera.updateProjectionMatrix()
        this.renderer.setSize(w, h, false)
        this.composer.setPixelRatio(this.renderer.getPixelRatio())
        this.composer.setSize(w, h)
        if(this.rig) this.rig.titleShift = this.titleShift()
    }

    tick()
    {
        this.timer.update()
        const dt = Math.min(this.timer.getDelta(), 1 / 20)
        // resize before drawing: resizing clears the canvas, so doing it after
        // the frame would show one blank frame each time the resolution changes
        this.quality.update(dt)
        this.step(dt)
        if(this.bloomOn) this.composer.render(dt)
        else this.renderer.render(this.renderPass.scene, this.camera)
        this.input.endFrame()
    }

    // debug helper: run the simulation forward without drawing
    simulate(seconds, dt = 1 / 30)
    {
        for(let t = 0; t < seconds; t += dt)
        {
            this.step(dt)
            this.input.endFrame()
        }
    }

    step(dt)
    {
        this.time += dt
        const time = this.time
        const input = this.input
        input.update(time)

        if(ui.modalOpen)
        {
            input.keys.clear()
            input.move.x = 0
            input.move.y = 0
        }

        // going through a door counts the building for the errands, once
        const inside = this.interior.active
        if(inside && !this.wasInside && this.errands.enterSite(this.interior.current?.site?.id)) this.pushErrands()
        this.wasInside = inside

        // inside a building only the room is updated and drawn: the city, the traffic and the weather are not
        if(this.interior.active)
        {
            this.interior.update(dt, time)
            this.renderPass.scene = this.interior.scene
            if(this.state === 'play') this.updatePrompt()
            return
        }
        this.renderPass.scene = this.scene
        // E at a front door goes in (before the player's own E, which is for vehicles)
        if(this.state === 'play' && this.player.mode === 'walk' && !this.player.nearVehicle && this.doorNear() && input.consume('KeyE')) this.interior.enter(this.doorNear())

        if(this.state !== 'title') this.player.update(dt, this.rig.yaw, time)

        if(this.settleTarget !== undefined)
        {
            let d = this.settleTarget - this.rig.yaw
            while(d > Math.PI) d -= Math.PI * 2
            while(d < -Math.PI) d += Math.PI * 2
            // the turn eases in over a second, so it never starts by snapping round at full speed
            const ramp = Math.min(1, Math.max(0, (time - this.settleStart) / 1.2))
            this.rig.yaw += d * (1 - Math.exp(-dt * 2.4)) * ramp * ramp * (3 - 2 * ramp)
            this.rig.lastDrag = time
            if(Math.abs(d) < 0.01 || input.drag.dx) this.settleTarget = undefined
        }

        this.rig.update(dt, time, this.player)
        const obstacles = this.state === 'title' ? [] : [ { x: this.player.x, z: this.player.z } ]
        this.world.night = this.environment.nightness ?? 0
        this.world.season = this.environment.season ?? 0
        this.world.update(time, dt, this.camera, obstacles)
        this.world.markers.update(time, this.visited)

        // light, sky and fog follow where we are
        const camDist = this.camera.position.length()
        // the sky only turns to space well above a normal flight, so the day and night show from the air
        const space = smoothstep(R * 2, R * 3, camDist)
        const focus = this.state === 'title' ? new THREE.Vector3(0, R, 0) : this.player.position
        this.environment.update(dt, focus, { camera: this.camera, space, time })
        this.lights.update(focus)
        this.occlusion.uFadeOn.value = this.rig.mode === 'follow' ? 1 : 0
        this.occlusion.uFadeTarget.value.copy(this.player.position).addScaledVector(this.player.up, 1.1)
        const sky = this.world.sky.userData.uniforms
        sky.uUp.value.copy(this.rig.localUp)
        sky.uSpace.value = space
        this.fog.near = THREE.MathUtils.lerp(this.environment.fogNear, 500, space)
        this.fog.far = THREE.MathUtils.lerp(this.environment.fogFar, 1400, space)
        // the HUD shows the season, the time and the weather
        if(Math.floor(time) !== Math.floor(time - dt)) ui.setSky(this.environment.label)

        if(this.state === 'play')
        {
            if(input.moving && this.time - this.helpTimer > 2.5) ui.fadeHelp()
            if(this.time - this.helpTimer > 25) ui.fadeHelp()
            this.updatePrompt()
            this.checkMarkers()
            const shore = smoothstep(14, 0, coastDistance(this.player.x, this.player.z))
            this.ambience.update(time, shore)
            const flying = this.player.mode === 'ride' && this.player.vehicle && this.player.vehicle.flight
            // the engines: a car while you drive it, the drone while the plane is in the air
            const vehicle = this.player.mode === 'ride' ? this.player.vehicle : null
            this.ambience.setVehicle({
                car: vehicle && vehicle.kind === 'car' ? Math.min(1, Math.abs(this.player.speed) / (vehicle.maxSpeed || 10)) : null,
                plane: flying && vehicle.kind === 'plane' ? vehicle.flight.throttle : null,
                heli: flying && vehicle.kind === 'heli' ? vehicle.flight.rotor : null
            })
            // the car radio: T tunes to the next station while driving a car
            const driving = this.player.mode === 'ride' && !!vehicle && vehicle.kind === 'car'
            this.ambience.radioDrive(driving)
            if(driving && input.consume('KeyT')) this.nextStation()
            if(this.player.mode === 'ride' && input.consume('KeyH')) this.ambience.sfx('horn')
            this.updateOnFoot(dt)
            ui.setRadio(driving ? this.radioLabel() : null)
            ui.setFlight(flying ? this.player.vehicle.flight : null)
            if(this.player.mode === 'chute') ui.setChute(this.player.chute)
            // a mission follows what you ride: its landings, rings and checkpoints are checked here
            this.updateMissions(dt)
            // in the air on a touch screen the HUD is a thin strip, so the view stays clear
            ui.setFlying(!!flying && isTouch)
            // the how-to card opens when you climb in (not on a touch screen, where it would cover the view)
            if(flying && !this.wasFlying)
            {
                const heli = this.player.vehicle.kind === 'heli'
                if(!isTouch && !heli) ui.showFlightTips(true)
                if(heli) ui.showArea('Helicopter', 'R climbs, F descends, W and S fly, A and D turn. Let go and it hovers')
                ui.fadeHelp()
            }
            if(!flying && this.wasFlying) ui.showFlightTips(false)
            this.wasFlying = !!flying
            this.updatePlaneTip()
            this.updateMap()
            this.updateErrands(dt)
            if(this.fullMap.isOpen) this.drawFullMap()
        }
    }

    // the mission on hand: the plane's place, in the sky and on the ground, is what it checks
    updateMissions(dt)
    {
        if(!missions.active) return
        missions.update(dt, this.rider(), { traffic: this.world.traffic.cars })
        // a siren warns when a timed mission is nearly out of time
        const left = missions.timeLeft
        if(left !== null && missions.active)
            for(const mark of [ 10, 5 ])
                if(left <= mark && !this.warned.has(mark)) { this.warned.add(mark); this.ambience.alarm() }
        const marks = missions.active ? missions.marks : null
        this.missionView.update(marks)
        this.player.ramps = marks ? marks.filter((mark) => mark.type === 'ramp') : []
        ui.setMission(missions.active ? missions : null)
    }

    // what the player is riding, for the missions: the vehicle's kind, and where and how fast it is
    rider()
    {
        const p = this.player
        // on foot counts, as a kind of its own (the courier run); swimming and scripted scenes do not
        if(p.mode === 'walk') return p.swimming ? null : { kind: 'walk', x: p.x, z: p.z, alt: 0, v: p.speed, onGround: p.jumpH === 0 }
        if(p.mode !== 'ride' || !p.vehicle) return null
        const v = p.vehicle
        if(v.flight)
        {
            const f = v.flight
            return { kind: v.kind, x: f.x, z: f.z, alt: f.ground + f.h, v: f.v, onGround: f.onGround }
        }
        return { kind: v.kind, x: p.x, z: p.z, alt: 0, v: Math.abs(p.speed), onGround: true }
    }

    // a tip above the plane while you stand next to it
    updatePlaneTip()
    {
        const p = this.player
        const plane = p.mode === 'walk' && p.nearVehicle && (p.nearVehicle.kind === 'plane' || p.nearVehicle.kind === 'heli') ? p.nearVehicle : null
        if(!plane || ui.modalOpen)
        {
            ui.setPlaneTip(null)
            return
        }
        const at = new THREE.Vector3()
        plane.model.root.getWorldPosition(at)
        at.y += 4.5
        at.project(this.camera)
        if(at.z > 1 || at.z < -1)
        {
            ui.setPlaneTip(null)
            return
        }
        ui.setPlaneTip({ x: (at.x + 1) / 2 * window.innerWidth, y: (1 - at.y) / 2 * window.innerHeight })
    }

    // the errands, measured in the city (never inside a building): a completed one gets a toast
    updateErrands(dt)
    {
        const done = this.errands.update(dt, this.errandWorld)
        for(const errand of done) ui.showArea('Errand done', errand.title)
        if(done.length) this.pushErrands()
        else if((this.errandTimer -= dt) <= 0) this.pushErrands()
    }

    // the phone's errands and the errand line under the minimap: pushed at most twice a second, or at once after a change
    pushErrands()
    {
        this.errandTimer = 0.5
        ui.setErrands(this.errands.summary())
        ui.setErrand(this.errandLine())
    }

    errandLine()
    {
        if(this.errands.allDone()) return 'All errands done'
        const c = this.errands.current()
        return c ? `Errand: ${c.title}, ${progressText(c)}` : 'All errands done'
    }

    // the city map: the stops, the airstrip, the plane and the route to the next stop
    drawFullMap()
    {
        const p = this.player
        this.fullMap.draw({
            player: { x: p.x, z: p.z, yaw: p.yaw },
            stops: missions.active ? this.mapStops.concat(this.missionStop()) : this.mapStops,
            vehicles: this.world.vehicles.map((v) => ({ kind: v.kind, x: v.x, z: v.z, yaw: v.yaw })),
            runways: this.world.airstrips.map((strip) => strip.runway.points),
            route: this.mapRoute || [],
            visited: this.visited,
            info: this.mapInfo
        })
    }

    // the line shown on the city map for a marker: how far, how long on foot, and which way to head first
    directions(target, distance)
    {
        const p = this.player
        const route = this.mapRoute || []
        const ahead = route.find((q) => Math.hypot(q.x - p.x, q.z - p.z) > 12) || target
        const bearing = Math.atan2(ahead.x - p.x, -(ahead.z - p.z)) // north is -z on the map
        const compass = [ 'north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west' ][Math.round(bearing / (Math.PI / 4) + 8) % 8]
        const d = distance || Math.hypot(target.x - p.x, target.z - p.z)
        const secs = Math.round(d / 4.4)
        const time = secs >= 60 ? `${Math.floor(secs / 60)} min ${secs % 60 ? `${secs % 60} s ` : ''}`.trim() : `${secs} s`
        const m = Math.round(d / 10) * 10 || 10
        return target.direct ? `${target.label}: ${m} m across the water. Head ${compass}` : `${target.label}: ${m} m, about ${time} on foot. Follow the road, head ${compass}`
    }

    // the active mission's target, drawn as a stop on the city map
    missionStop()
    {
        const t = missions.target
        return t ? [ { id: 'mission', x: t.x, z: t.z, label: t.label, color: '#7CFFB2', size: 9 } ] : []
    }

    updateMap()
    {
        // the map does not need every frame
        this.mapFrame = (this.mapFrame || 0) + 1
        if(this.mapFrame % 2) return
        const next = this.nextStop()
        const mission = missions.target
        const blips = this.world.interactables.map((i) => ({
            x: i.marker ? i.marker.x : i.x,
            z: i.marker ? i.marker.z : i.z,
            color: i.content.id === 'contact' ? '#2DE2E6' : i.content.id === 'career' || i.content.id === 'achievements' ? '#FFE45E' : '#FF3EA5',
            dim: this.visited.has(i.content.id),
            size: next && next === i ? 8 : 6
        }))
        for(const v of this.world.vehicles)
            if(this.player.vehicle !== v) blips.push({ x: v.x, z: v.z, color: '#FFF6EC', size: 4 })
        for(const m of this.fullMap.markers) blips.push({ x: m.x, z: m.z, color: '#2DE2E6', size: 6, label: String(m.id) })
        // a mission's target comes first: the minimap points straight at it, across the sea if need be
        // then a marker you dropped on the map, then the next stop
        const pin = this.fullMap.target
        if(pin && Math.hypot(pin.x - this.player.x, pin.z - this.player.z) < 8) this.fullMap.clearActive()
        // a marker on the main island is reached by road; one across the sea, in a straight line
        const onMain = (t) => coastRadius(Math.atan2(t.z, t.x)) - Math.hypot(t.x, t.z) > 0
        const pinTarget = !mission && pin ? { ...pin, direct: !onMain(pin) } : null
        const target = mission || pinTarget || (next ? (next.marker || next) : null)
        const p = this.player
        this.mapRoute = mission ? [] : target?.direct ? [ { x: p.x, z: p.z }, { x: target.x, z: target.z } ] : this.minimap.routePoints(p, target)
        const distance = this.minimap.update(this.player, this.rig.yaw, blips, target)
        const metres = distance ? `${Math.round(distance / 10) * 10 || 10} m` : ''
        ui.setProgress(this.visited.size, this.stops.length, missions.cash)
        this.mapInfo = pinTarget ? this.directions(pinTarget, distance) : ''
        if(mission) ui.setNext(`Mission: ${mission.label}${metres ? `, ${metres}` : ''}`)
        else if(target === pinTarget) ui.setNext(`${target.label}${metres ? `, ${metres}` : ''}`)
        else ui.setNext(next ? `Next: ${next.content.place}${distance ? `, ${Math.round(distance / 10) * 10 || 10} m` : ''}` : 'Chai at the beach is always open')
    }
}

let app
if(!webglAvailable())
{
    ui.openPage()
    document.querySelector('[data-action="close-page"]').hidden = true
}
else
{
    app = new App()
    requestAnimationFrame(() => app.build())
}
