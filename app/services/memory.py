"""Pinecone policy retrieval and thread-isolated semantic memory. No offline fallback."""
import hashlib, json, time
from functools import lru_cache
from app.config import settings
DIM = 1024

@lru_cache(maxsize=1)
def client():
    from pinecone import Pinecone
    if not settings.pinecone_api_key:
        raise RuntimeError('PINECONE_API_KEY is required')
    return Pinecone(api_key=settings.pinecone_api_key)

def ensure_index():
    from pinecone import ServerlessSpec
    pc = client()
    if settings.pinecone_index not in pc.list_indexes().names():
        pc.create_index(name=settings.pinecone_index, dimension=DIM, metric='cosine',
                        spec=ServerlessSpec(cloud=settings.pinecone_cloud, region=settings.pinecone_region))
    for _ in range(60):
        info = pc.describe_index(settings.pinecone_index)
        if info.dimension != DIM:
            raise RuntimeError(f'Pinecone index has dimension {info.dimension}; expected {DIM}')
        if info.status.get('ready'):
            return pc.Index(settings.pinecone_index)
        time.sleep(2)
    raise RuntimeError('Pinecone index not ready within 120 seconds')

@lru_cache(maxsize=1)
def index():
    return ensure_index()

def _embed_bedrock(text):
    """AWS Bedrock Titan Text Embeddings V2 (primary design; kept as the default)."""
    from app.services.aws_client import bedrock_runtime_client
    body = json.dumps({'inputText': text, 'dimensions': DIM, 'normalize': True})
    runtime = bedrock_runtime_client(settings.bedrock_embed_region or None)
    r = runtime.invoke_model(modelId=settings.bedrock_embed_model, body=body,
                             contentType='application/json', accept='application/json')
    vector = json.loads(r['body'].read())['embedding']
    if len(vector) != DIM:
        raise RuntimeError('Embedding dimension mismatch')
    return vector

def _embed_pinecone(text, input_type):
    """Pinecone-hosted multilingual-e5-large (1024 dims). Works with the Pinecone key only."""
    r = client().inference.embed(model=settings.pinecone_embed_model, inputs=[text],
                                 parameters={'input_type': input_type, 'truncate': 'END'})
    item = getattr(r, 'data', r)[0]
    vector = getattr(item, 'values', None)
    if vector is None:
        vector = item['values']
    vector = list(vector)
    if len(vector) != DIM:
        raise RuntimeError(f'Embedding dimension mismatch: got {len(vector)}, expected {DIM}')
    return vector

def embedding(text, input_type='passage'):
    """input_type is 'passage' for stored text and 'query' for search text (used by Pinecone e5 only)."""
    provider = (settings.embedding_provider or 'bedrock').strip().lower()
    if provider == 'pinecone':
        return _embed_pinecone(text, input_type)
    if provider == 'bedrock':
        return _embed_bedrock(text)
    raise ValueError("EMBEDDING_PROVIDER must be 'bedrock' or 'pinecone'")

def seed_policies(docs):
    idx = index()
    for doc in docs:
        content = f"{doc['title']}\n{doc['body']}"
        idx.upsert(vectors=[{'id': str(doc['id']), 'values': embedding(content, 'passage'),
                             'metadata': {'text': content, 'title': doc['title']}}], namespace='company-policy')
    return {'indexed': len(docs), 'namespace': 'company-policy'}

def search_policies(question, top_k=4):
    result = index().query(vector=embedding(question, 'query'), top_k=top_k, include_metadata=True,
                           namespace='company-policy')
    return [m.metadata['text'] for m in result.matches if m.metadata and m.metadata.get('text')]

def upsert_fact(thread_id, key, value):
    """Stable vector ID overwrites old preference when updated; scoped by thread."""
    text = f'{key}: {value}'
    vector_id = hashlib.sha256(f'{thread_id}:{key}'.encode()).hexdigest()
    index().upsert(vectors=[{'id': vector_id, 'values': embedding(text, 'passage'),
                             'metadata': {'text': text, 'thread_id': thread_id, 'key': key}}],
                   namespace='customer-memory')

def search_memories(thread_id, question, top_k=5):
    result = index().query(vector=embedding(question, 'query'), top_k=top_k, include_metadata=True,
                           namespace='customer-memory', filter={'thread_id': {'$eq': thread_id}})
    return [m.metadata['text'] for m in result.matches if m.metadata and m.metadata.get('text')]
