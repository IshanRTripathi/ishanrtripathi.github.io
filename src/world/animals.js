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

// body parts are built facing +z, feet on y = 0
const MODELS = {
    sheep: (k) => { k.box(0.7, 0.55, 1.0, '#F4F1E8', { y: 0.35 }); k.box(0.3, 0.3, 0.3, '#3A2F2B', { y: 0.7, z: 0.6 }); for(const [ x, z ] of [ [ -0.22, -0.35 ], [ 0.22, -0.35 ], [ -0.22, 0.35 ], [ 0.22, 0.35 ] ]) k.box(0.1, 0.38, 0.1, '#3A2F2B', { x, z }) },
    cow: (k) => { k.box(0.9, 0.8, 1.7, '#F6F2EA', { y: 0.6 }); k.box(0.5, 0.4, 0.55, '#2B2522', { y: 0.95, x: 0.2, z: -0.1 }); k.box(0.5, 0.5, 0.5, '#F6F2EA', { y: 1.05, z: 1.05 }); k.box(0.22, 0.2, 0.15, '#E9A9A0', { y: 1.0, z: 1.35 }); for(const [ x, z ] of [ [ -0.3, -0.6 ], [ 0.3, -0.6 ], [ -0.3, 0.6 ], [ 0.3, 0.6 ] ]) k.box(0.14, 0.62, 0.14, '#2B2522', { x, z }) },
    deer: (k) => { k.box(0.5, 0.55, 1.2, '#B67A47', { y: 0.8 }); k.box(0.28, 0.7, 0.28, '#B67A47', { y: 1.15, z: 0.55 }); k.box(0.26, 0.28, 0.4, '#C48A56', { y: 1.8, z: 0.75 }); k.box(0.05, 0.4, 0.05, '#E7D8B8', { y: 2.0, x: -0.1, z: 0.7 }); k.box(0.05, 0.4, 0.05, '#E7D8B8', { y: 2.0, x: 0.1, z: 0.7 }); for(const [ x, z ] of [ [ -0.15, -0.45 ], [ 0.15, -0.45 ], [ -0.15, 0.45 ], [ 0.15, 0.45 ] ]) k.box(0.08, 0.85, 0.08, '#8A5A33', { x, z }) },
    goat: (k) => { k.box(0.45, 0.5, 0.9, '#D9D2C4', { y: 0.5 }); k.box(0.26, 0.3, 0.34, '#EDE7DA', { y: 0.95, z: 0.55 }); k.box(0.04, 0.22, 0.04, '#5A4A3A', { y: 1.2, x: -0.08, z: 0.5 }); k.box(0.04, 0.22, 0.04, '#5A4A3A', { y: 1.2, x: 0.08, z: 0.5 }); for(const [ x, z ] of [ [ -0.14, -0.3 ], [ 0.14, -0.3 ], [ -0.14, 0.3 ], [ 0.14, 0.3 ] ]) k.box(0.07, 0.5, 0.07, '#5A4A3A', { x, z }) },
    penguin: (k) => { k.box(0.4, 0.7, 0.34, '#1F2433', { y: 0.12 }); k.box(0.3, 0.55, 0.12, '#F6F6F2', { y: 0.16, z: 0.12 }); k.box(0.3, 0.26, 0.3, '#1F2433', { y: 0.78 }); k.box(0.12, 0.08, 0.14, '#F2A33A', { y: 0.85, z: 0.2 }) },
    flamingo: (k) => { k.box(0.4, 0.4, 0.7, '#F58FA8', { y: 0.95 }); k.box(0.1, 0.8, 0.1, '#F58FA8', { y: 1.1, z: 0.3 }); k.box(0.2, 0.18, 0.28, '#F58FA8', { y: 1.9, z: 0.4 }); k.box(0.07, 0.07, 0.16, '#2A2326', { y: 1.9, z: 0.6 }); k.box(0.05, 0.95, 0.05, '#EE7792', { x: -0.1 }); k.box(0.05, 0.95, 0.05, '#EE7792', { x: 0.1 }) }
}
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
        const meshes = {}
        for(const island of ISLANDS)
        {
            const random = mulberry32(island.seed * 13 + 5)
            for(const [ kind, count ] of island.animals || [])
            {
                for(let i = 0; i < count; i++)
                {
                    const home = this.pick(island, random)
                    if(!home) continue
                    if(!meshes[kind]) { const k = new Kit(); MODELS[kind](k); meshes[kind] = k.mesh() }
                    const mesh = meshes[kind].clone()
                    mesh.castShadow = false
                    const size = 0.85 + random() * 0.3
                    mesh.scale.setScalar(size)
                    this.group.add(mesh)
                    this.list.push({ mesh, island, kind, x: home.x, z: home.z, home, yaw: random() * 6.28, goal: null, wait: random() * 4, speed: SPEED[kind] * (0.8 + random() * 0.4), phase: random() * 10, random })
                }
            }
        }
        this.list.forEach((a) => this.put(a, 0))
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

    put(a, bob)
    {
        const y = heightAt(a.x, a.z) + bob
        a.mesh.position.copy(surfacePoint(a.x, a.z, y))
        a.mesh.quaternion.copy(frameQuaternion(a.x, a.z, a.yaw))
    }

    update(dt, time)
    {
        for(const a of this.list)
        {
            let bob = 0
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
                        if(animalSpotOk(a.island, nx, nz)) { a.x = nx; a.z = nz; bob = Math.abs(Math.sin((time + a.phase) * 7 * a.speed)) * 0.06 }
                        else a.goal = null
                    }
                }
            }
            this.put(a, bob)
        }
    }
}
