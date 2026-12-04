# path_traversal

A file path built from input reaches a read, write or delete without being confined to a base directory.

Defined by: [CWE-22](https://cwe.mitre.org/data/definitions/22.html)

## Report it when

- A source is joined to a base directory and the result is used with no check that it stays under the base after resolving `..` and symlinks.
- A file tool for an agent accepts any path, absolute or relative.
- An archive is extracted with entry names used as paths (zip slip).

## Not a candidate

- The resolved path is checked to start with the resolved base plus a separator, before the call.
- The name is matched against a fixed list or a strict pattern such as `^[a-z0-9_-]+\.md$`.

## Examples

A read-file tool for the model:

```js
const filePath = path.join(WORKSPACE, args.filename);
return fs.readFile(filePath, 'utf-8');
```

Archive extraction in Python:

```python
for m in tar.getmembers():
    tar.extract(m, dest)  # member names like ../../.bashrc
```
