// Scroll story for the home page: a liquid-metal puddle rises into a coin,
// the coin folds into a gift box, a ribbon wraps it, and a golden slice rises out.
import * as THREE from 'three'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'

const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v))
const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2)
const seg = (p: number, a: number, b: number) => ease(clamp((p - a) / (b - a)))
const mix = (a: number, b: number, t: number) => a + (b - a) * t

export function mountStage(host: HTMLElement, canvas: HTMLCanvasElement, onStep: (i: number) => void, manual = false) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' })
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2))
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.outputColorSpace = THREE.SRGBColorSpace
  const scene = new THREE.Scene()
  const pmrem = new THREE.PMREMGenerator(renderer)
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture
  const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 100)

  const key = new THREE.DirectionalLight(0xffffff, 1.4)
  key.position.set(3, 5, 4)
  scene.add(key)

  // ---- the morphing body ----
  const geo = new THREE.SphereGeometry(1, 120, 90)
  const pos = geo.attributes.position as THREE.BufferAttribute
  const dirs = Float32Array.from(pos.array as Float32Array)
  const ink = new THREE.MeshPhysicalMaterial({ color: 0x0d0d0f, metalness: 0.85, roughness: 0.14, clearcoat: 1, clearcoatRoughness: 0.05, envMapIntensity: 1.3 })
  const body = new THREE.Mesh(geo, ink)
  const root = new THREE.Group()
  scene.add(root)
  root.add(body)

  // ---- ribbon + bow (coral) ----
  const coral = new THREE.MeshPhysicalMaterial({ color: 0xe8553b, metalness: 0.2, roughness: 0.32, clearcoat: 0.8, transparent: true })
  const ribbon = new THREE.Group()
  const bandA = new THREE.Mesh(new THREE.BoxGeometry(2.02, 0.26, 2.02), coral)
  bandA.scale.set(1, 1, 1)
  const bandV = new THREE.Mesh(new THREE.BoxGeometry(0.28, 2.07, 2.07), coral)
  const bandZ = new THREE.Mesh(new THREE.BoxGeometry(2.07, 2.07, 0.28), coral)
  bandA.visible = false // horizontal band would hide the box face; the cross on top reads better
  const loopGeo = new THREE.TorusGeometry(0.34, 0.09, 20, 48)
  const loopL = new THREE.Mesh(loopGeo, coral)
  const loopR = new THREE.Mesh(loopGeo, coral)
  loopL.position.set(-0.32, 1.2, 0); loopL.rotation.set(0.25, 0.6, 0.55); loopL.scale.set(1.3, 0.75, 1)
  loopR.position.set(0.32, 1.2, 0); loopR.rotation.set(0.25, -0.6, -0.55); loopR.scale.set(1.3, 0.75, 1)
  const knot = new THREE.Mesh(new THREE.SphereGeometry(0.13, 24, 16), coral)
  knot.position.set(0, 1.08, 0)
  ribbon.add(bandA, bandV, bandZ, loopL, loopR, knot)
  root.add(ribbon)

  // ---- the golden slice ----
  const gold = new THREE.MeshPhysicalMaterial({ color: 0xf0bd55, metalness: 1, roughness: 0.16, clearcoat: 0.8, envMapIntensity: 1.6 })
  const wedge = new THREE.Mesh(new THREE.CylinderGeometry(1.15, 1.15, 0.32, 64, 1, false, -Math.PI / 6, Math.PI / 3), gold)
  const sliceG = new THREE.Group()
  // stand the wedge up facing the camera, point down, centred on its middle
  wedge.rotation.x = Math.PI / 2
  wedge.rotation.y = 0
  wedge.position.set(0, 0, 0)
  const wedgeTurn = new THREE.Group()
  wedgeTurn.add(wedge)
  wedge.rotation.set(-Math.PI / 2, 0, 0) // crust on top, tip pointing down
  wedge.position.set(0, -0.72, 0)
  sliceG.add(wedgeTurn)
  root.add(sliceG)

  // ---- soft floor shadow ----
  const sc = document.createElement('canvas'); sc.width = sc.height = 128
  const g2 = sc.getContext('2d')!
  const grd = g2.createRadialGradient(64, 64, 0, 64, 64, 64)
  grd.addColorStop(0, 'rgba(0,0,0,0.55)'); grd.addColorStop(1, 'rgba(0,0,0,0)')
  g2.fillStyle = grd; g2.fillRect(0, 0, 128, 128)
  const shadow = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(sc), transparent: true, depthWrite: false }))
  shadow.rotation.x = -Math.PI / 2
  shadow.position.y = -1.25
  root.add(shadow)

  // ---- scroll progress ----
  let target = 0, shown = 0, lastStep = -1, raf = 0, visible = true, t0 = performance.now()
  const onScroll = () => {
    const r = host.getBoundingClientRect()
    target = clamp(-r.top / Math.max(1, r.height - innerHeight))
  }
  addEventListener('scroll', onScroll, { passive: true })
  const io = new IntersectionObserver(([e]) => { visible = e.isIntersecting })
  io.observe(host)

  const resize = () => {
    const w = canvas.clientWidth, h = canvas.clientHeight
    renderer.setSize(w, h, false)
    camera.aspect = w / h
    // phones: object in the middle under the headline; laptops: object on the right
    const tall = w < h
    camera.position.set(0, 1.1, tall ? 15.5 : 12)
    camera.lookAt(0, tall ? 0.45 : 0.1, 0)
    root.position.x = tall ? 0 : Math.min(2.4, (w / h - 1) * 2.2)
    camera.updateProjectionMatrix()
  }
  addEventListener('resize', resize)
  resize()

  const v = new THREE.Vector3()
  function shape(p: number, time: number) {
    // stage weights
    const rise = seg(p, 0.05, 0.25) // puddle -> drop
    const coin = seg(p, 0.22, 0.42) // drop -> coin
    const box = seg(p, 0.45, 0.62) // coin -> box
    const liquid = 1 - seg(p, 0.3, 0.5) // wobble fades as it hardens
    const arr = pos.array as Float32Array
    for (let i = 0; i < arr.length; i += 3) {
      const dx = dirs[i], dy = dirs[i + 1], dz = dirs[i + 2]
      // puddle: wide flat blob resting on the floor
      const n = Math.sin(dx * 3.1 + time * 1.3) * Math.cos(dz * 2.7 - time * 1.1) + 0.5 * Math.sin((dx + dz) * 5 + time * 2)
      const px = dx * 1.55 * (1 + 0.08 * n), pz = dz * 1.55 * (1 + 0.08 * n)
      const py = -1.18 + (dy + 1) * 0.14 + 0.05 * n * (dy > 0 ? 1 : 0)
      // drop: round, liquid sphere
      const wob = 0.07 * liquid * Math.sin(dx * 4 + time * 2.2) * Math.sin(dy * 3.3 - time * 1.7) * Math.sin(dz * 3.7 + time)
      const sx = dx * (1 + wob), sy = dy * (1 + wob), sz = dz * (1 + wob)
      // coin: flat cylinder facing the camera
      const c = Math.hypot(dx, dy), s = Math.abs(dz)
      const k = c > 1e-4 ? Math.pow(c, 0.18) / c : 0
      const cx = dx * k * 1.12, cy = dy * k * 1.12, cz = Math.sign(dz) * Math.pow(s, 0.18) * 0.2
      // box: rounded cube
      const bx = Math.sign(dx) * Math.pow(Math.abs(dx), 0.16), by = Math.sign(dy) * Math.pow(Math.abs(dy), 0.16), bz = Math.sign(dz) * Math.pow(Math.abs(dz), 0.16)
      let x = mix(px, sx, rise), y = mix(py, sy, rise), z = mix(pz, sz, rise)
      x = mix(x, cx, coin); y = mix(y, cy, coin); z = mix(z, cz, coin)
      x = mix(x, bx, box); y = mix(y, by, box); z = mix(z, bz, box)
      arr[i] = x; arr[i + 1] = y; arr[i + 2] = z
    }
    pos.needsUpdate = true
    geo.computeVertexNormals()
    return { rise, coin, box }
  }

  function frame(now: number, forced?: number) {
    if (forced == null) {
      raf = requestAnimationFrame((n) => frame(n))
      if (!visible) return
      if (!document.body.contains(canvas)) return stop()
      shown += (target - shown) * 0.09
    } else shown = forced
    const p = shown, time = (now - t0) / 1000
    const { rise, coin, box } = shape(p, time)

    // body motion: rises off the floor, coin spins once, box sits turned 3/4
    const lift = rise * (1 - box) * 0.25
    body.position.y = lift + Math.sin(time * 1.4) * 0.04 * rise
    const spin = seg(p, 0.3, 0.55) * Math.PI * 2
    body.rotation.set(mix(0, 0.32, box), spin + mix(0, -0.65, box) + time * 0.15 * (1 - rise), 0)
    const bs = mix(1, 0.92, box)
    body.scale.setScalar(bs)

    // ribbon drops on: shrinks from a bit larger onto the box and fades in
    const wrap = seg(p, 0.6, 0.72)
    const out = seg(p, 0.8, 0.92)
    ribbon.visible = wrap > 0.001 && out < 0.999
    ribbon.rotation.copy(body.rotation)
    ribbon.position.copy(body.position)
    coral.opacity = wrap * (1 - out)
    const bow = seg(p, 0.69, 0.78)
    loopL.visible = loopR.visible = knot.visible = bow > 0.001
    knot.scale.setScalar(Math.max(bow, 0.001))

    // unwrap: ribbon pops, box sinks and shrinks, golden slice rises out of it
    const boxScale = bs * mix(1, 0.62, out)
    body.scale.setScalar(boxScale)
    body.position.y -= out * 0.85
    ribbon.position.y = body.position.y
    ribbon.scale.setScalar(mix(1.25, 1, wrap) * boxScale * (1 + out * 0.3))
    sliceG.visible = out > 0.001
    sliceG.position.set(0, mix(-0.4, 1.25, out) + Math.sin(time * 1.6) * 0.05 * out, 0.2)
    sliceG.rotation.set(0.38, Math.sin(time * 0.8) * 0.55, Math.sin(time * 1.1) * 0.05)
    sliceG.scale.setScalar(mix(0.3, 1.05, out))

    const lowest = -1.18
    shadow.scale.setScalar(mix(3.6, 2.9, rise) * (1 - 0.15 * clamp(body.position.y - lowest)))
    ;(shadow.material as THREE.MeshBasicMaterial).opacity = mix(0.9, 0.7, rise)

    const step = p < 0.2 ? 0 : p < 0.56 ? 1 : p < 0.79 ? 2 : 3
    if (step !== lastStep) { lastStep = step; onStep(step) }
    renderer.render(scene, camera)
  }
  function stop() {
    cancelAnimationFrame(raf)
    removeEventListener('scroll', onScroll)
    removeEventListener('resize', resize)
    io.disconnect()
    renderer.dispose()
  }
  onScroll()
  if (manual) {
    t0 = 0
    return Object.assign(stop, { draw: (p: number, time: number) => frame(time * 1000, p) })
  }
  raf = requestAnimationFrame((n) => frame(n))
  return stop
}
