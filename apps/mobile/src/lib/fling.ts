import { type AnimationCallback, type AnimationObject, defineAnimation } from 'react-native-reanimated'

/** UIKit's normal deceleration: what is left of a fling's speed after each millisecond. */
const DECELERATION = 0.998
/** How stiffly an edge sends back what ran past it (per second): 900 points a second goes 28 past. */
const EDGE_STIFFNESS = 12
const STILL = 10

interface Fling extends AnimationObject<number> {
  current: number
  velocity: number
  phase: 'coast' | 'edge'
  from: number
  start: number
  edge: number
}

/**
 * A scroll view's fling, as UIKit's: it coasts to a stop, slowing at the system's rate, and an edge
 * it reaches still moving it runs past on a critically damped spring, the further the faster, and
 * comes back to. Reanimated's own rubber band runs far past and limps back; this is the one a
 * scroll view has. `velocity` is in points a second.
 */
export function withFling(velocity: number, lower: number, upper: number, callback?: AnimationCallback): number {
  'worklet'
  return defineAnimation<Fling>(0, () => {
    'worklet'
    const toEdge = (animation: Fling, edge: number, speed: number, now: number) => {
      'worklet'
      animation.phase = 'edge'
      animation.edge = edge
      animation.velocity = speed
      animation.start = now
      animation.current = edge
    }
    const onStart = (animation: Fling, value: number, now: number) => {
      animation.current = value
      animation.from = value
      animation.start = now
      animation.velocity = velocity
      animation.phase = 'coast'
      if (value <= lower && velocity < 0) toEdge(animation, lower, velocity, now)
      else if (value >= upper && velocity > 0) toEdge(animation, upper, velocity, now)
    }
    const onFrame = (animation: Fling, now: number): boolean => {
      if (animation.phase === 'coast') {
        const t = now - animation.start
        const decay = Math.pow(DECELERATION, t)
        const speed = velocity * decay
        const x = animation.from + ((velocity / 1000) * (decay - 1)) / Math.log(DECELERATION)
        if (x < lower) {
          toEdge(animation, lower, speed, now)
        } else if (x > upper) {
          toEdge(animation, upper, speed, now)
        } else {
          animation.current = x
          return Math.abs(speed) < STILL
        }
      }
      const s = (now - animation.start) / 1000
      const offset = animation.velocity * s * Math.exp(-EDGE_STIFFNESS * s)
      if (s > 1 / EDGE_STIFFNESS && Math.abs(offset) < 0.5) {
        animation.current = animation.edge
        return true
      }
      animation.current = animation.edge + offset
      return false
    }
    return {
      onFrame,
      onStart,
      callback,
      // Unset, as withDecay leaves it: a current of 0 here breaks the start.
      current: undefined,
      velocity,
      phase: 'coast',
      from: 0,
      start: 0,
      edge: 0,
    } as unknown as Fling
  }) as unknown as number
}
