# insecure_deserialization

Untrusted bytes, such as a downloaded model or dataset, reach a deserializer that can run code or build arbitrary objects.

Defined by: [CWE-502](https://cwe.mitre.org/data/definitions/502.html), [OWASP Top 10 A08:2025 Software or Data Integrity Failures](https://owasp.org/Top10/2025/A08_2025-Software_or_Data_Integrity_Failures/)

## Report it when

- ML and data files: `pickle.load(s)`, `torch.load` without `weights_only=True`, `joblib.load`, `numpy.load(allow_pickle=True)`, `pandas.read_pickle`, `dill`, `cloudpickle`, Keras `load_model` on a Lambda layer, or `trust_remote_code=True` in a Hugging Face loader, on a file from a download, an upload, a hub, a cache another user writes, or a path a source picks.
- Other languages: Java `ObjectInputStream.readObject`, XStream, Jackson default typing; .NET `BinaryFormatter`, `NetDataContractSerializer`, Json.NET `TypeNameHandling` other than `None`; PHP `unserialize`; Ruby `Marshal.load` and `YAML.load` on Psych before 4; Go `encoding/gob` into an interface; Node `node-serialize`, `serialize-javascript` passed to `eval`.
- Python `yaml.load` without `SafeLoader`, `shelve`, or `marshal` on untrusted input.

## Not a candidate

- A safe format with a plain loader: `safetensors`, JSON, `yaml.safe_load`, `torch.load(..., weights_only=True)`.
- A file the repository ships and nothing outside it can replace, such as a fixture checked in beside the code.

## Examples

A model checkpoint fetched from a URL a user gives:

```python
path = hf_hub_download(repo_id=user_repo, filename="model.pt")
model = torch.load(path)
```

Task payloads from a queue in Node:

```js
const task = serialize.unserialize(msg.content.toString());
```

A Java endpoint reading an object stream:

```java
Object o = new ObjectInputStream(request.getInputStream()).readObject();
```
