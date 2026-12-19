from pydantic_settings import BaseSettings, SettingsConfigDict

class Settings(BaseSettings):
    # --- AWS Bedrock (primary design of this project) ---
    aws_access_key_id: str = ''
    aws_secret_access_key: str = ''
    aws_session_token: str = ''
    aws_region: str = 'us-east-1'
    bedrock_chat_model: str = 'amazon.nova-lite-v1:0'
    bedrock_embed_model: str = 'amazon.titan-embed-text-v2:0'
    bedrock_embed_region: str = ''  # empty = use AWS_REGION

    # --- Chat model provider switch ---
    # LLM_PROVIDER: 'bedrock' | 'gemini'  (the only thing that decides; nothing is auto-detected)
    #   bedrock -> always use BEDROCK_CHAT_MODEL on AWS Bedrock
    #   gemini  -> always use LLM_MODEL via the Google Gemini API
    # If LLM_PROVIDER is missing from .env, it defaults to bedrock.
    llm_provider: str = 'bedrock'
    llm_model: str = ''
    google_api_key: str = ''

    # --- Embedding provider switch ---
    # EMBEDDING_PROVIDER: 'bedrock' (default) | 'pinecone'
    #   pinecone -> Pinecone-hosted multilingual-e5-large (1024 dims, same as the Titan V2 setup)
    embedding_provider: str = 'bedrock'
    pinecone_embed_model: str = 'multilingual-e5-large'

    pinecone_api_key: str = ''
    pinecone_index: str = 'enterprise-multi-agent'
    pinecone_cloud: str = 'aws'
    pinecone_region: str = 'us-east-1'
    database_url: str = ''
    rius_api_key: str = ''
    rius_service_name: str = 'enterprise-multi-agent'
    rius_capture_content: bool = False
    enable_nemo: bool = True
    model_config = SettingsConfigDict(env_file='.env', extra='ignore')

    
settings=Settings()
