# SPDX-License-Identifier: GPL-2.0-or-later
# Copyright (C) 2026 Daniel Illescas Romero. The text of the licence: ../python/LICENSE
"""Writes src/bpy.ts, the TypeScript types of Blender's Python API, from the names and signatures Blender itself reports:

    blender -b --factory-startup -P scripts/bpy-types.py -- src/bpy.ts

Only names and types: Blender's descriptions are GPL text and stay out.
"""
import inspect
import json
import re
import sys
import types

import bpy

OUT = sys.argv[sys.argv.index("--") + 1]
MATH = {"TRANSLATION": "Vector", "DIRECTION": "Vector", "VELOCITY": "Vector", "ACCELERATION": "Vector", "XYZ": "Vector", "XYZ_LENGTH": "Vector", "COORDINATES": "Vector",
        "EULER": "Euler", "QUATERNION": "Quaternion", "MATRIX": "Matrix"}
# The declared type is a base class, or says too little to be useful in a scene.
OVERRIDE = {("Object", "data"): "any", ("NodeSocket", "default_value"): "any", ("bpy_struct", "id_data"): "any"}
RESERVED = set("break case catch class const continue debugger default delete do else enum export extends false finally for function if import in instanceof new null return super switch this throw true try typeof var void while with yield let static await async interface package private protected public implements".split())

HEAD = """/**
 * Blender's Python API as TypeScript types. Made from Blender %s by scripts/bpy-types.py: don't edit it by hand.
 *
 * What Blender may leave empty (no active object, no camera) is typed as if it were there, and a list of names also takes
 * any other string, because add-ons add their own. Blender checks both when the scene runs.
 */
/* eslint-disable */
type Str<T extends string> = T | (string & {});
/** Numbers to assign: a list, or another vector. */
type Numbers = Iterable<number>;
type Rows = Iterable<Iterable<number>>;

export interface Numeric extends Iterable<number> { [index: number]: number; readonly length: number }
interface MathType<T> extends Iterable<number> { [index: number]: number; copy(): T; freeze(): T }
export interface Vector extends MathType<Vector> {
  x: number; y: number; z: number; w: number; length: number; readonly length_squared: number;
  normalized(): Vector; normalize(): void; dot(v: Numbers): number; cross(v: Numbers): Vector; lerp(v: Numbers, factor: number): Vector;
  angle(v: Numbers, fallback?: number): number; rotate(r: Euler | Quaternion | Matrix): void; to_track_quat(track?: string, up?: string): Quaternion; to_tuple(precision?: number): number[];
}
export interface Color extends MathType<Color> { r: number; g: number; b: number; h: number; s: number; v: number; hsv: Numbers }
export interface Euler extends MathType<Euler> { x: number; y: number; z: number; order: string; to_matrix(): Matrix; to_quaternion(): Quaternion; rotate_axis(axis: string, angle: number): void }
export interface Quaternion extends MathType<Quaternion> { w: number; x: number; y: number; z: number; to_euler(order?: string): Euler; to_matrix(): Matrix; slerp(q: Quaternion, factor: number): Quaternion; inverted(): Quaternion }
export interface Matrix extends Iterable<Vector> {
  [index: number]: Vector; readonly length: number; translation: Vector; copy(): Matrix; inverted(): Matrix; transposed(): Matrix;
  to_euler(order?: string): Euler; to_quaternion(): Quaternion; to_scale(): Vector; to_translation(): Vector; to_3x3(): Matrix; to_4x4(): Matrix; decompose(): [Vector, Quaternion, Vector];
}

/** By number, by name (`objects["Cube"]`; use `get` for names that are also methods, such as "new") or in a loop. */
export interface Items<T> extends Iterable<T> {
  readonly [index: number]: T;
  readonly length: number;
  get(name: string): T | null;
  find(name: string): number;
  keys(): string[];
  values(): T[];
  items(): [string, T][];
  foreach_get(attribute: string, buffer: unknown): void;
  /** `values` can be a typed array of the attribute's type, which is much faster than a list. */
  foreach_set(attribute: string, values: Numbers | ArrayLike<boolean>): void;
}
export type ListOf<T> = Items<T> & { readonly [name: string]: T };

/** An operator. Its settings are named arguments; the first argument can be an execution context. */
export interface OperatorCall<Settings> {
  (context: string, settings?: Settings): Set<string>;
  (settings?: Settings): Set<string>;
  poll(): boolean;
}

export interface bpy_struct {
  readonly id_data: any;
  readonly bl_rna: any;
  as_pointer(): number;
  keyframe_insert(data_path: string, options?: { index?: number; frame?: number; group?: string; options?: Set<string>; keytype?: string }): boolean;
  keyframe_delete(data_path: string, options?: { index?: number; frame?: number; group?: string }): boolean;
  driver_add(path: string, index?: number): any;
  driver_remove(path: string, index?: number): boolean;
  animation_data_create(): AnimData;
  animation_data_clear(): void;
  path_from_id(property?: string): string;
  path_resolve(path: string, coerce?: boolean): any;
  is_property_set(property: string): boolean;
  property_unset(property: string): void;
  keys(): string[];
  /** Custom properties. */
  get(name: string, fallback?: any): any;
}
"""
# Members of the context that depend on where one asks. These are there without a window.
CONTEXT = {"object": "Object", "active_object": "Object", "selected_objects": "Object[]", "selected_editable_objects": "Object[]", "editable_objects": "Object[]",
           "visible_objects": "Object[]", "objects_in_mode": "Object[]", "active_bone": "any", "active_pose_bone": "PoseBone", "edit_object": "Object"}


def quoted(name):
    # "new" without quotes would be a constructor.
    return name if name != "new" and re.fullmatch(r"[A-Za-z_$][\w$]*", name) else json.dumps(name)


def argument(name):
    return f"{name}_" if name in RESERVED or name == "arguments" else name


classes = {}  # identifier -> bl_rna


def reach(rna):
    if rna is None or rna.identifier in classes:
        return
    classes[rna.identifier] = rna
    reach(rna.base)
    for p in rna.properties:
        reach(getattr(p, "fixed_type", None))
        reach(getattr(p, "srna", None))
    for f in rna.functions:
        for p in f.parameters:
            reach(getattr(p, "fixed_type", None))
            reach(getattr(p, "srna", None))


def enum(p):
    try:
        names = [i.identifier for i in (p.enum_items_static or p.enum_items) if i.identifier]
    except Exception:
        names = []
    names = list(dict.fromkeys(names))
    text = f"Str<{' | '.join(json.dumps(n) for n in names)}>" if 0 < len(names) <= 80 else "string"
    return f"Set<{text}>" if p.is_enum_flag else text


def value(p):
    """(what reading gives, what can be assigned)"""
    kind = p.type
    if kind in ("BOOLEAN", "INT", "FLOAT"):
        if not getattr(p, "is_array", False):
            t = "boolean" if kind == "BOOLEAN" else "number"
            return t, t
        if kind == "BOOLEAN":
            return "ArrayLike<boolean> & Iterable<boolean>", "Iterable<boolean>"
        length, sub = p.array_length, p.subtype
        dimensions = [d for d in p.array_dimensions if d]
        if len(dimensions) > 1 or sub == "MATRIX":
            return "Matrix", "Rows"
        if sub in ("COLOR", "COLOR_GAMMA"):
            return ("Color" if length == 3 else "Numeric"), "Numbers"
        t = MATH.get(sub, "Numeric")
        return ("Vector" if t == "Matrix" else t), "Numbers"
    if kind == "STRING":
        return "string", "string"
    if kind == "ENUM":
        t = enum(p)
        return t, t
    if kind == "POINTER":
        t = name_of(p.fixed_type)
        return t, t if p.is_never_none else f"{t} | null"
    if kind == "COLLECTION":
        t = f"ListOf<{name_of(p.fixed_type)}>"
        return (f"{t} & {name_of(p.srna)}" if p.srna else t), t
    return "any", "any"


def name_of(rna):
    return rna.identifier if rna else "any"


def method(f):
    required, optional, results = [], [], []
    for p in f.parameters:
        read, write = value(p)
        if p.is_output:
            results.append(read)
        elif p.is_required and not optional:
            required.append(f"{argument(p.identifier)}: {write}")
        else:
            optional.append(f"{quoted(p.identifier)}?: {write}")
    if optional:
        required.append(f"named?: {{ {'; '.join(optional)} }}")
    result = "void" if not results else results[0] if len(results) == 1 else f"[{', '.join(results)}]"
    return f"({', '.join(required)}): {result}"


def python_members(identifier, known):
    """Methods and properties written in Python, such as Mesh.from_pydata."""
    cls = getattr(bpy.types, identifier, None)
    for name, member in sorted(vars(cls).items()) if cls else ():
        if name.startswith("_") or name in known or name.startswith("bl_"):
            continue
        if isinstance(member, property):
            yield f"readonly {quoted(name)}: any;"
        elif isinstance(member, types.FunctionType) and name not in ("draw", "poll", "execute", "invoke", "modal", "check", "register", "unregister"):
            arguments = []
            for a in list(inspect.signature(member).parameters.values())[1:]:
                if a.kind in (a.VAR_POSITIONAL, a.VAR_KEYWORD):
                    continue
                arguments.append(f"{argument(a.name)}{'?' if a.default is not a.empty or (arguments and '?:' in arguments[-1]) else ''}: any")
            yield f"{quoted(name)}({', '.join(arguments)}): any;"


def struct(rna):
    identifier, base = rna.identifier, rna.base
    inherited = {p.identifier for p in base.properties} if base else set()
    lines, known = [], set()
    for p in rna.properties:
        name = p.identifier
        if name == "rna_type" or name in inherited:
            continue
        known.add(name)
        read, write = value(p)
        if (identifier, name) in OVERRIDE:
            read = write = OVERRIDE[identifier, name]
        # Vectors and groups of settings can be changed in place, even when they can't be replaced.
        if p.is_readonly or p.type == "COLLECTION":
            lines.append(f"readonly {quoted(name)}: {read};")
        elif read == write:
            lines.append(f"{quoted(name)}: {read};")
        else:
            lines.append(f"get {quoted(name)}(): {read}; set {quoted(name)}(v: {write});")
    own = {f.identifier for f in base.functions} if base else set()
    for f in rna.functions:
        if f.identifier in own or f.identifier in known:
            continue
        known.add(f.identifier)
        signature = SPECIAL.get((identifier, f.identifier)) or method(f)
        lines.append(f"{quoted(f.identifier)}{signature};")
    if identifier == "NodeSocket":
        lines.append("default_value: any;")
    if identifier == "Context":
        lines += [f"readonly {k}: {v};" for k, v in CONTEXT.items() if k not in known]
    lines += python_members(identifier, known | inherited | own)
    extends = f"extends {base.identifier} " if base else "extends bpy_struct "
    # Collections with methods (bpy.data.objects) are joined with ListOf<T>, which has the rest.
    if not base and identifier in COLLECTIONS:
        extends = ""
    return f"export interface {identifier} {extends}{{\n" + "".join(f"  {l}\n" for l in lines) + "}\n"


def subclass_map(title, pairs):
    return f"export interface {title} {{\n" + "".join(f"  {json.dumps(k)}: {v};\n" for k, v in sorted(pairs.items())) + "}\n"


def identifiers(function, parameter):
    return [i.identifier for i in function.parameters[parameter].enum_items if i.identifier]


for n in dir(bpy.types):
    c = getattr(bpy.types, n)
    rna = getattr(c, "bl_rna", None)
    if rna is not None and rna.identifier != "bpy_struct":
        bases = {b.__name__ for b in c.__mro__[1:]}
        if not bases & {"Panel", "Menu", "Header", "UIList", "Operator", "Macro", "KeyingSetInfo", "OperatorProperties", "AssetShelf", "FileHandler"}:
            reach(rna)
COLLECTIONS = {p.srna.identifier for r in classes.values() for p in r.properties if p.type == "COLLECTION" and p.srna}

# new("SUBSURF") gives a SubsurfModifier: found by making one of each.
nodes = {n: n for n, r in classes.items() if (c := getattr(bpy.types, n, None)) and issubclass(c, bpy.types.Node) and n not in ("Node", "NodeInternal", "ShaderNode", "CompositorNode", "TextureNode", "GeometryNode", "FunctionNode", "NodeCustomGroup")}
modifiers, constraints, lights = {}, {}, {}
made = [bpy.data.objects.new("m", bpy.data.meshes.new("m")), bpy.data.objects.new("c", bpy.data.curves.new("c", "CURVE"))]
for grease in ("grease_pencils", "grease_pencils_v3"):
    if hasattr(bpy.data, grease):
        try:
            made.append(bpy.data.objects.new("g", getattr(bpy.data, grease).new("g")))
        except Exception:
            pass
for kind in identifiers(bpy.types.ObjectModifiers.bl_rna.functions["new"], "type"):
    for o in made:
        try:
            m = o.modifiers.new("x", kind)
        except Exception:
            continue
        if m:
            modifiers[kind] = m.bl_rna.identifier
            break
for kind in identifiers(bpy.types.ObjectConstraints.bl_rna.functions["new"], "type"):
    constraints[kind] = made[0].constraints.new(kind).bl_rna.identifier
for kind in identifiers(bpy.types.BlendDataLights.bl_rna.functions["new"], "type"):
    lights[kind] = bpy.data.lights.new("x", kind).bl_rna.identifier
SPECIAL = {
    ("Nodes", "new"): "<K extends keyof NodeTypes>(type: K, named?: { use_transform?: boolean }): NodeTypes[K]",
    ("ObjectModifiers", "new"): "<K extends keyof ModifierTypes>(name: string, type: K): ModifierTypes[K]",
    ("ObjectConstraints", "new"): "<K extends keyof ConstraintTypes>(type: K): ConstraintTypes[K]",
    ("BlendDataLights", "new"): "<K extends keyof LightTypes>(name: string, type: K): LightTypes[K]",
}


def operators():
    out = ["export interface Operators {\n"]
    for module in sorted(dir(bpy.ops)):
        if module.startswith("_"):
            continue
        out.append(f"  {quoted(module)}: {{\n")
        group = getattr(bpy.ops, module)
        for name in sorted(dir(group)):
            if name.startswith("_"):
                continue
            try:
                rna = getattr(group, name).get_rna_type()
            except Exception:
                continue
            settings = [f"{quoted(p.identifier)}?: {value(p)[1] if p.type not in ('POINTER', 'COLLECTION') else 'any'}" for p in rna.properties if p.identifier != "rna_type"]
            out.append(f"    {quoted(name)}: OperatorCall<{{ {'; '.join(settings)} }}>;\n")
        out.append("  };\n")
    out.append("}\n")
    return "".join(out)


TAIL = """/** The `bpy` module. */
export interface Bpy {
  readonly data: BlendData;
  readonly context: Context;
  readonly ops: Operators;
  readonly app: { readonly version: [number, number, number]; readonly version_string: string; readonly [name: string]: any };
  readonly path: any;
  readonly props: any;
  readonly types: any;
  readonly utils: any;
  readonly msgbus: any;
}
"""
parts = [HEAD % bpy.app.version_string, subclass_map("NodeTypes", nodes), subclass_map("ModifierTypes", modifiers), subclass_map("ConstraintTypes", constraints), subclass_map("LightTypes", lights)]
parts += [struct(classes[n]) for n in sorted(classes)]
parts += [operators(), TAIL]
with open(OUT, "w", encoding="utf8") as f:
    f.write("\n".join(parts))
print(f"{len(classes)} classes, {len(nodes)} nodes, {len(modifiers)} modifiers, {len(constraints)} constraints")
