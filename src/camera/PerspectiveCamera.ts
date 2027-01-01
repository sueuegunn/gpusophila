import {Matrix4, Vector3} from 'mathue';
import {fail} from '../log.ts';
import type {Camera} from './Camera.ts';

/** Gives the roll of the camera, by either its up or its right */
type CameraRoll =
  | {readonly up: Vector3; readonly right?: undefined}
  | {readonly right: Vector3; readonly up?: undefined};

type PerspectiveCameraOptions = CameraRoll & {
  readonly position: Vector3;
  readonly target: Vector3;
  /** Radian */
  readonly verticalFov: number;
  readonly near: number;
  readonly far: number;
};

class PerspectiveCamera implements Camera {
  readonly position: Vector3;
  readonly target: Vector3;
  verticalFov: number;
  near: number;
  far: number;

  private readonly rollAxis: Vector3;
  private isRollRight: boolean;
  private readonly forward: Vector3;
  private readonly up: Vector3;
  private readonly view: Matrix4;

  constructor(options: PerspectiveCameraOptions) {
    this.position = options.position.clone();
    this.target = options.target.clone();
    this.verticalFov = options.verticalFov;
    this.near = options.near;
    this.far = options.far;

    this.rollAxis = Vector3.zero();
    this.isRollRight = false;
    this.forward = Vector3.zero();
    this.up = Vector3.zero();
    this.view = Matrix4.identity();
    this.setRoll(options);
  }

  setRoll(roll: CameraRoll): void {
    this.isRollRight = roll.right !== undefined;
    this.rollAxis.copy(roll.right ?? roll.up);
  }

  writeViewProjection(aspect: number, out: Matrix4): void {
    const {position, target, near, far, verticalFov, forward, up, view} = this;
    forward.copy(target).subtract(position);
    if (!(forward.length() > 1e-6)) {
      fail('PerspectiveCamera: position and target are the same point (or not a number). Move one of them.');
    }
    if (!(near > 0 && far > near)) {
      fail(`PerspectiveCamera: near=${near}, far=${far} must satisfy 0 < near < far.`);
    }
    if (!(verticalFov > 0 && verticalFov < Math.PI)) {
      fail(`PerspectiveCamera: verticalFov=${verticalFov} must be between 0 and PI. It is in radians, not degrees.`);
    }

    if (this.isRollRight) {
      up.copy(this.rollAxis).cross(forward);
    } else {
      up.copy(this.rollAxis);
    }
    view.setIdentity().lookAt(position, target, up);
    out.perspective(verticalFov, near, far, aspect, {depthZeroToOne: true}).multiply(view);
  }
}

export {PerspectiveCamera};
export type {CameraRoll, PerspectiveCameraOptions};
