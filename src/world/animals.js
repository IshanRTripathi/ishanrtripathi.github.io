import * as THREE from 'three'
import { Kit } from '../models/kit.js'
import { ISLANDS, islandSigned, structureSpots } from './islands.js'
import { distanceToSegment, CLEAR } from './runways.js'
import { heightAt } from './terrain.js'
import { surfacePoint, frameQuaternion } from '../core/geo.js'
import { mulberry32 } from '../core/noise.js'

// The animals that live on a few islands (an island lists them as animals: [[kind, count], ...]):
// penguins on the ice, sheep and cows on the downs, goats on the crags, deer in the meadow,
// flamingos in the mangroves. Each is one small clay mesh that wanders near its home, stops to
// graze now and then, and keeps off the airstrip, the buildings and the water.

// Each animal is a small rig of clay parts facing +z, feet on y = 0: a body, a head on a neck
// pivot, a tail, and legs (or flippers) on hip pivots, so they can swing. Rounded bodies are
// low-detail spheres squashed to shape; the rest is boxes. Walking swings the legs in diagonal
// pairs (front-left with back-right), bobs the body at twice the stride and nods the head; a
// resting animal lowers its head to graze. The motion is kept small: big swings look cartoonish.
const part = (name, x, y, z, build) =>
{
    const k = new Kit()
    build(k)
    const g = new THREE.Group()
    g.name = name
    g.position.set(x, y, z)
    g.add(k.mesh())
    return g
}
// four legs on hip pivots at height y: front/back by z, left/right by x; each leg hangs down by h
const legs = (y, x, zf, zb, h, w, color, hoof) => [ [ 'legFL', x, zf ], [ 'legFR', -x, zf ], [ 'legBL', x, zb ], [ 'legBR', -x, zb ] ]
    .map(([ n, lx, lz ]) => part(n, lx, y, lz, (k) => { k.box(w, h, w, color, { y: -h }); if(hoof) k.box(w * 1.05, h * 0.18, w * 1.05, hoof, { y: -h }) }))

const MODELS = {
    sheep: () => [
        part('body', 0, 0, 0, (k) => { k.sphere(0.5, '#F6F2E8', { y: 0.72, sx: 0.8, sy: 0.75, sz: 1.15 }, 1); for(const [ x, y, z ] of [ [ 0.22, 1.0, 0.2 ], [ -0.22, 1.0, -0.1 ], [ 0, 1.08, -0.35 ], [ 0.28, 0.82, -0.4 ], [ -0.28, 0.82, 0.35 ] ]) k.sphere(0.22, '#FBF8EF', { x, y, z }, 1) }),
        part('head', 0, 0.9, 0.55, (k) => { k.box(0.24, 0.26, 0.36, '#3B302C', { y: -0.12, z: 0.12 }); k.box(0.12, 0.05, 0.1, '#E8B7A8', { y: -0.2, z: 0.3 }); k.box(0.1, 0.05, 0.16, '#3B302C', { x: 0.17, y: 0.0, z: 0.0, rz: -0.4 }); k.box(0.1, 0.05, 0.16, '#3B302C', { x: -0.17, y: 0.0, z: 0.0, rz: 0.4 }); k.sphere(0.025, '#FFF', { x: 0.1, y: -0.02, z: 0.26 }); k.sphere(0.025, '#FFF', { x: -0.1, y: -0.02, z: 0.26 }) }),
        part('tail', 0, 0.85, -0.6, (k) => k.sphere(0.1, '#FBF8EF', { y: -0.05 }, 1)),
        ...legs(0.45, 0.2, 0.34, -0.34, 0.45, 0.09, '#3B302C')
    ],
    cow: () => [
        part('body', 0, 0, 0, (k) => { k.sphere(0.5, '#F7F3EC', { y: 1.0, sx: 0.95, sy: 0.85, sz: 1.7 }, 1); k.sphere(0.3, '#2B2522', { x: 0.28, y: 1.15, z: -0.2, sx: 0.8, sy: 0.9, sz: 1.2 }, 1); k.sphere(0.24, '#2B2522', { x: -0.3, y: 1.05, z: 0.45, sx: 0.7, sy: 0.9, sz: 1 }, 1); k.sphere(0.2, '#EBA9A0', { y: 0.55, z: -0.5, sx: 0.8, sy: 0.7 }, 1) }),
        part('head', 0, 1.25, 0.95, (k) => { k.box(0.38, 0.4, 0.5, '#F7F3EC', { y: -0.28, z: 0.2 }); k.box(0.3, 0.2, 0.18, '#EBA9A0', { y: -0.4, z: 0.5 }); k.box(0.07, 0.07, 0.2, '#EADFC4', { x: 0.2, y: -0.02, z: 0.1, rz: -0.5 }); k.box(0.07, 0.07, 0.2, '#EADFC4', { x: -0.2, y: -0.02, z: 0.1, rz: 0.5 }); k.box(0.2, 0.06, 0.12, '#2B2522', { x: 0.28, y: -0.12, z: 0.0, rz: -0.3 }); k.box(0.2, 0.06, 0.12, '#2B2522', { x: -0.28, y: -0.12, z: 0.0, rz: 0.3 }); k.sphere(0.035, '#111', { x: 0.17, y: -0.16, z: 0.36 }); k.sphere(0.035, '#111', { x: -0.17, y: -0.16, z: 0.36 }) }),
        part('tail', 0, 1.35, -0.95, (k) => { k.box(0.06, 0.8, 0.06, '#F7F3EC', { y: -0.8 }); k.box(0.12, 0.2, 0.12, '#2B2522', { y: -0.95 }) }),
        ...legs(0.72, 0.32, 0.65, -0.65, 0.72, 0.15, '#F7F3EC', '#2B2522')
    ],
    deer: () => [
        part('body', 0, 0, 0, (k) => { k.sphere(0.4, '#B97B49', { y: 1.15, sx: 0.65, sy: 0.7, sz: 1.5 }, 1); k.sphere(0.3, '#F1E4CF', { y: 0.95, z: 0.0, sx: 0.8, sy: 0.5, sz: 1.4 }, 1); for(const [ x, y, z ] of [ [ 0.18, 1.4, 0.0 ], [ -0.15, 1.4, -0.25 ], [ 0.16, 1.35, -0.4 ] ]) k.sphere(0.04, '#F4E9D8', { x, y, z }) }),
        part('head', 0, 1.45, 0.55, (k) => { k.box(0.2, 0.7, 0.2, '#B97B49', { y: 0.0, z: 0.12, rx: -0.5 }); k.box(0.24, 0.26, 0.4, '#C88F5A', { y: 0.55, z: 0.5 }); k.box(0.1, 0.08, 0.1, '#2B2320', { y: 0.5, z: 0.72 }); k.box(0.05, 0.4, 0.05, '#E4D5B3', { x: 0.07, y: 0.9, z: 0.45, rz: -0.35 }); k.box(0.05, 0.4, 0.05, '#E4D5B3', { x: -0.07, y: 0.9, z: 0.45, rz: 0.35 }); k.box(0.1, 0.16, 0.05, '#B97B49', { x: 0.14, y: 0.72, z: 0.4, rz: -0.6 }); k.box(0.1, 0.16, 0.05, '#B97B49', { x: -0.14, y: 0.72, z: 0.4, rz: 0.6 }) }),
        part('tail', 0, 1.3, -0.62, (k) => k.box(0.1, 0.18, 0.08, '#F7EFE0', { y: -0.05, rx: 0.4 })),
        ...legs(0.9, 0.14, 0.45, -0.45, 0.9, 0.07, '#8E5C33', '#3A2A1E')
    ],
    goat: () => [
        part('body', 0, 0, 0, (k) => { k.sphere(0.34, '#E1DACB', { y: 0.68, sx: 0.65, sy: 0.7, sz: 1.35 }, 1); k.sphere(0.12, '#CFC7B6', { y: 0.78, z: 0.0, sx: 1.1, sy: 0.3, sz: 3 }, 1) }),
        part('head', 0, 0.85, 0.45, (k) => { k.box(0.2, 0.22, 0.32, '#EEE7D8', { y: -0.06, z: 0.12 }); k.box(0.07, 0.14, 0.05, '#7A6A56', { y: -0.28, z: 0.28 }); k.box(0.04, 0.3, 0.04, '#5C4A3A', { x: 0.07, y: 0.14, z: -0.02, rx: -0.5 }); k.box(0.04, 0.3, 0.04, '#5C4A3A', { x: -0.07, y: 0.14, z: -0.02, rx: -0.5 }); k.box(0.12, 0.05, 0.1, '#E1DACB', { x: 0.14, y: 0.0, z: 0.0, rz: -0.5 }); k.box(0.12, 0.05, 0.1, '#E1DACB', { x: -0.14, y: 0.0, z: 0.0, rz: 0.5 }) }),
        part('tail', 0, 0.82, -0.48, (k) => k.box(0.06, 0.14, 0.06, '#E1DACB', { y: 0, rx: -0.5 })),
        ...legs(0.5, 0.13, 0.32, -0.32, 0.5, 0.065, '#6A5A48', '#3A2E24')
    ],
    penguin: () => [
        part('body', 0, 0, 0, (k) => { k.sphere(0.3, '#1F2433', { y: 0.5, sx: 0.8, sy: 1.5, sz: 0.8 }, 1); k.sphere(0.24, '#F6F6F2', { y: 0.46, z: 0.07, sx: 0.8, sy: 1.5, sz: 0.7 }, 1); k.sphere(0.04, '#FFF', { x: 0.1, y: 0.82, z: 0.2 }); k.sphere(0.04, '#FFF', { x: -0.1, y: 0.82, z: 0.2 }) }),
        part('head', 0, 0.8, 0.0, (k) => { k.sphere(0.2, '#1F2433', { y: 0.12 }, 1); k.box(0.1, 0.06, 0.16, '#F2A33A', { y: 0.1, z: 0.2 }) }),
        part('tail', 0, 0.2, -0.22, (k) => k.box(0.1, 0.06, 0.18, '#1F2433')),
        part('legFL', 0.26, 0.5, 0.0, (k) => k.box(0.05, 0.4, 0.2, '#171B28', { y: -0.4, rz: -0.15 })),
        part('legFR', -0.26, 0.5, 0.0, (k) => k.box(0.05, 0.4, 0.2, '#171B28', { y: -0.4, rz: 0.15 })),
        part('legBL', 0.1, 0.1, 0.05, (k) => k.box(0.1, 0.06, 0.2, '#F2A33A', { y: -0.1, z: 0.05 })),
        part('legBR', -0.1, 0.1, 0.05, (k) => k.box(0.1, 0.06, 0.2, '#F2A33A', { y: -0.1, z: 0.05 }))
    ],
    flamingo: () => [
        part('body', 0, 0, 0, (k) => { k.sphere(0.3, '#F58FA8', { y: 1.1, sx: 0.8, sy: 0.8, sz: 1.3 }, 1); k.box(0.3, 0.06, 0.4, '#E8607F', { y: 1.15, z: -0.1, rx: 0.1 }) }),
        part('head', 0, 1.2, 0.25, (k) => { k.box(0.08, 0.5, 0.08, '#F58FA8', { y: 0.0, z: 0.0, rx: 0.15 }); k.box(0.08, 0.5, 0.08, '#F58FA8', { y: 0.45, z: 0.05, rx: -0.2 }); k.sphere(0.11, '#F58FA8', { y: 0.95, z: 0.12 }, 1); k.box(0.07, 0.07, 0.2, '#F7E4D8', { y: 0.92, z: 0.26 }); k.box(0.07, 0.05, 0.08, '#2A2326', { y: 0.9, z: 0.36 }) }),
        part('tail', 0, 1.1, -0.35, (k) => k.box(0.14, 0.05, 0.3, '#E8607F', { z: -0.1 })),
        ...[ [ 'legFL', 0.08, 0.05 ], [ 'legFR', -0.08, 0.05 ], [ 'legBL', 0.08, -0.05 ], [ 'legBR', -0.08, -0.05 ] ].map(([ n, x, z ]) => part(n, x, 0.95, z, (k) => { k.box(0.035, 0.95, 0.035, '#F07C98', { y: -0.95 }); k.box(0.1, 0.03, 0.12, '#F07C98', { y: -0.95, z: 0.04 }) }))
    ]
}
// how far a leg swings (radians), and how low a resting head dips to graze (negative: looks around instead)
const STRIDE = { sheep: 0.5, cow: 0.4, deer: 0.5, goat: 0.55, penguin: 0.0, flamingo: 0.35 }
const DIP = { sheep: 0.9, cow: 0.85, deer: 0.8, goat: 0.7, penguin: 0, flamingo: 0.9 }
const SPEED = { sheep: 0.7, cow: 0.6, deer: 1.4, goat: 1.0, penguin: 0.6, flamingo: 0.7 }
const ROAM = 16 // how far from its home an animal wanders

// where an animal may stand: dry land inland of the beach, off the strip and the buildings
export function animalSpotOk(island, x, z)
{
    if(islandSigned(island, x, z) < 4) return false
    if(island.clearSeg && distanceToSegment(island.clearSeg, x, z) < CLEAR.half + 3) return false
    return !structureSpots(island).some((s) => Math.hypot(x - s.x, z - s.z) < 6)
}

export class Animals
{
    constructor()
    {
        this.group = new THREE.Group()
        this.list = []
        const rigs = {}
        for(const island of ISLANDS)
        {
            const random = mulberry32(island.seed * 13 + 5)
            for(const [ kind, count ] of island.animals || [])
            {
                for(let i = 0; i < count; i++)
                {
                    const home = this.pick(island, random)
                    if(!home) continue
                    if(!rigs[kind])
                    {
                        const rig = new THREE.Group()
                        const body = new THREE.Group()
                        body.name = 'rig'
                        body.add(...MODELS[kind]())
                        rig.add(body)
                        rig.traverse((o) => { o.castShadow = false })
                        rigs[kind] = rig
                    }
                    const mesh = rigs[kind].clone()
                    mesh.scale.setScalar(0.85 + random() * 0.3)
                    this.group.add(mesh)
                    const get = (n) => mesh.getObjectByName(n)
                    this.list.push({
                        mesh, island, kind, x: home.x, z: home.z, home, yaw: random() * 6.28, goal: null, wait: random() * 4,
                        speed: SPEED[kind] * (0.8 + random() * 0.4), phase: random() * 10, random, walk: 0, graze: 0,
                        rig: get('rig'), head: get('head'), tail: get('tail'), legs: [ get('legFL'), get('legBR'), get('legFR'), get('legBL') ]
                    })
                }
            }
        }
        this.list.forEach((a) => this.put(a))
    }

    // a random good spot on an island, near `around` when given
    pick(island, random, around, range = ROAM)
    {
        for(let t = 0; t < 40; t++)
        {
            const a = random() * Math.PI * 2
            const d = Math.sqrt(random()) * (around ? range : island.extent - 6)
            const c = around || island.at
            const x = c.x + Math.cos(a) * d
            const z = c.z + Math.sin(a) * d
            if(animalSpotOk(island, x, z)) return { x, z }
        }
        return null
    }

    put(a)
    {
        a.mesh.position.copy(surfacePoint(a.x, a.z, heightAt(a.x, a.z)))
        a.mesh.quaternion.copy(frameQuaternion(a.x, a.z, a.yaw))
    }

    // swing the legs, bob the body, nod or lower the head, wag the tail
    animate(a, dt, time, moving)
    {
        a.walk += ((moving ? 1 : 0) - a.walk) * Math.min(1, dt * 6)
        a.graze += ((!moving && a.wait > 0.8 ? 1 : 0) - a.graze) * Math.min(1, dt * 2.5)
        if(moving) a.phase += dt * a.speed * 4.2
        const swing = Math.sin(a.phase) * STRIDE[a.kind] * a.walk
        // the legs are listed in diagonal pairs: front-left and back-right, then front-right and back-left
        a.legs[0].rotation.x = a.legs[1].rotation.x = swing
        a.legs[2].rotation.x = a.legs[3].rotation.x = -swing
        if(a.kind === 'penguin') a.rig.rotation.z = Math.sin(a.phase) * 0.14 * a.walk // a waddle
        a.rig.position.y = Math.abs(Math.sin(a.phase)) * 0.05 * a.walk
        const dip = DIP[a.kind] * a.graze * (0.8 + 0.2 * Math.sin(time * 1.3 + a.phase * 0.2))
        a.head.rotation.x = dip + Math.sin(a.phase * 2 + 1) * 0.05 * a.walk
        if(a.kind === 'penguin') a.head.rotation.y = Math.sin(time * 0.8 + a.phase) * 0.6 * (1 - a.walk) * (a.wait > 0 ? 1 : 0)
        a.tail.rotation.z = Math.sin(time * 3 + a.phase) * (a.kind === 'cow' ? 0.15 : 0.35) * (1 - a.walk * 0.5)
    }

    update(dt, time)
    {
        for(const a of this.list)
        {
            let moving = false
            if(a.wait > 0) a.wait -= dt
            else if(!a.goal)
            {
                a.goal = this.pick(a.island, a.random, a.home)
                if(!a.goal) a.wait = 5
            }
            else
            {
                const dx = a.goal.x - a.x
                const dz = a.goal.z - a.z
                const d = Math.hypot(dx, dz)
                if(d < 0.5) { a.goal = null; a.wait = 2 + a.random() * 6 }
                else
                {
                    // turn towards the goal, then walk; the stride is a small bob
                    const want = Math.atan2(dx, dz)
                    let turn = want - a.yaw
                    while(turn > Math.PI) turn -= Math.PI * 2
                    while(turn < -Math.PI) turn += Math.PI * 2
                    a.yaw += Math.sign(turn) * Math.min(Math.abs(turn), dt * 2.5)
                    if(Math.abs(turn) < 0.6)
                    {
                        const nx = a.x + Math.sin(a.yaw) * a.speed * dt
                        const nz = a.z + Math.cos(a.yaw) * a.speed * dt
                        if(animalSpotOk(a.island, nx, nz)) { a.x = nx; a.z = nz; moving = true }
                        else a.goal = null
                    }
                }
            }
            this.animate(a, dt, time, moving)
            this.put(a)
        }
    }
}
