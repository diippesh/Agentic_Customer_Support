import logging, time
from functools import lru_cache
from langchain_aws import ChatBedrock
from langchain_core.messages import SystemMessage, HumanMessage
from app.config import settings
from app.services.aws_client import bedrock_runtime_client


def active_provider():
    """Chat provider comes only from LLM_PROVIDER in .env: 'bedrock' or 'gemini'. No auto-detection."""
    provider = (settings.llm_provider or 'bedrock').strip().lower()
    if provider not in ('bedrock', 'gemini'):
        raise ValueError("LLM_PROVIDER must be 'bedrock' or 'gemini'")
    return provider


def _bedrock_chat():
    """AWS Bedrock chat model (primary design; kept as the default fallback)."""
    return ChatBedrock(model_id=settings.bedrock_chat_model, client=bedrock_runtime_client(),
                       region_name=settings.aws_region, model_kwargs={'temperature': 0})


def _gemini_chat():
    """Google Gemini chat model, used while Bedrock access is restricted."""
    if not settings.google_api_key:
        raise RuntimeError('GOOGLE_API_KEY is required when using the gemini provider')
    if not settings.llm_model:
        raise RuntimeError('LLM_MODEL is required when using the gemini provider')
    from langchain_google_genai import ChatGoogleGenerativeAI

    def _map_kwargs(kwargs):
        # NeMo Guardrails passes the OpenAI-style 'max_tokens' on every call; the Gemini API calls it
        # 'max_output_tokens' and rejects unknown names.
        if 'max_tokens' in kwargs:
            kwargs['max_output_tokens'] = kwargs.pop('max_tokens')
        return kwargs

    class GeminiChat(ChatGoogleGenerativeAI):
        def _generate(self, messages, stop=None, run_manager=None, **kwargs):
            return super()._generate(messages, stop, run_manager, **_map_kwargs(kwargs))

        async def _agenerate(self, messages, stop=None, run_manager=None, **kwargs):
            return await super()._agenerate(messages, stop, run_manager, **_map_kwargs(kwargs))

        def _stream(self, messages, stop=None, run_manager=None, **kwargs):
            return super()._stream(messages, stop, run_manager, **_map_kwargs(kwargs))

        async def _astream(self, messages, stop=None, run_manager=None, **kwargs):
            async for chunk in super()._astream(messages, stop, run_manager, **_map_kwargs(kwargs)):
                yield chunk

    # Temperature is left at the model default (Gemini 3.x models are tuned for it).
    return GeminiChat(model=settings.llm_model, google_api_key=settings.google_api_key)


@lru_cache(maxsize=1)
def chat_model():
    return _gemini_chat() if active_provider() == 'gemini' else _bedrock_chat()


def respond(system, question):
    started = time.perf_counter()
    output = chat_model().invoke([SystemMessage(content=system), HumanMessage(content=question)]).content
    logging.getLogger('uvicorn.error').info('LLM call (%s) took %.2fs', active_provider(), time.perf_counter() - started)
    if isinstance(output, str):
        return output
    if isinstance(output, list):
        return ' '.join(x.get('text', '') for x in output if isinstance(x, dict)).strip()
    return str(output)
