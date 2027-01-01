import {Matrix4, Quaternion, Vector3} from 'mathue';

class Transform {
  readonly position: Vector3;
  readonly rotation: Quaternion;
  readonly scale: Vector3;

  constructor(position = Vector3.zero(), rotation = Quaternion.identity(), scale = Vector3.one()) {
    this.position = position.clone();
    this.rotation = rotation.clone();
    this.scale = scale.clone();
  }

  clone(): Transform {
    return new Transform(this.position, this.rotation, this.scale);
  }

  copy(other: Transform): Transform {
    this.position.copy(other.position);
    this.rotation.copy(other.rotation);
    this.scale.copy(other.scale);
    return this;
  }

  /** Moves this toward the other. 0 keeps this, and 1 is the other. */
  mix(other: Transform, weight: number): Transform {
    this.position.lerp(other.position, weight);
    this.rotation.slerp(other.rotation, weight);
    this.scale.lerp(other.scale, weight);
    return this;
  }

  /** Multiplies this transform to the right of the matrix */
  multiplyTo(matrix: Matrix4): Matrix4 {
    return matrix
      .multiplyTranslation(this.position)
      .multiplyRotation(this.rotation)
      .multiplyScale(this.scale);
  }
}

export {Transform};
